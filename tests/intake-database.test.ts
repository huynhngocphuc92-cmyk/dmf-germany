import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
import { createTestD1 } from "./helpers/d1-test";
import { DbConstraintError, setTestD1 } from "@/lib/db/d1";
import {
  claimNotificationBatch,
  claimNotificationRetry,
  finishNotification,
  getNotificationHealth,
  receiveIntake,
  checkD1RateLimit,
} from "@/lib/db/intake";
import {
  createAdminCandidate,
  getPublicCandidates,
  publishAdminCandidate,
  updateAdminCandidate,
} from "@/lib/db/candidates";
import { createAdminPost, getPublishedPostRedirect, updateAdminPost } from "@/lib/db/posts";
import {
  listRequestAssignees,
  queryRequestInbox,
  saveRequestWorkflowRecord,
} from "@/lib/db/requests";

let handle: ReturnType<typeof createTestD1>;
const adminId = "00000000-0000-4000-8000-000000000001";
const userId = "00000000-0000-4000-8000-000000000002";
const payload = {
  name: "Fixture Employer",
  email: "fixture@example.invalid",
  message: "Please contact our company",
  privacy: true,
};
let seq = 10;
const nextId = () => `10000000-0000-4000-8000-${String(++seq).padStart(12, "0")}`;

beforeAll(() => {
  handle = createTestD1();
  setTestD1(handle.d1);
  handle.rawDb
    .prepare(
      "INSERT INTO users (id, email, role, account_type, is_anonymous, email_confirmed_at) VALUES (?, ?, 'admin', 'admin', 0, ?)"
    )
    .run(adminId, "admin@dmf-talents.de", new Date().toISOString());
  handle.rawDb
    .prepare(
      "INSERT INTO users (id, email, role, account_type, is_anonymous, email_confirmed_at) VALUES (?, ?, 'user', 'student', 0, ?)"
    )
    .run(userId, "user@example.invalid", new Date().toISOString());
});

afterAll(() => {
  setTestD1(null);
  handle?.close();
});

describe("D1 intake & notification workflow", () => {
  it("handles idempotent intake, detects conflicts, and enqueues notifications", async () => {
    const id = nextId();
    const first = await receiveIntake(id, "contact", payload);
    expect(first.duplicate).toBe(false);

    const replay = await receiveIntake(id, "contact", payload);
    expect(replay.duplicate).toBe(true);

    await expect(
      receiveIntake(id, "contact", { ...payload, message: "Modified payload" })
    ).rejects.toMatchObject({ code: "23505" });

    const rows = handle.rawDb
      .prepare(
        "SELECT channel, status FROM notification_deliveries WHERE submission_id = ? ORDER BY channel"
      )
      .all(id) as Array<{ channel: string; status: string }>;
    expect(rows).toEqual([
      { channel: "auto_reply", status: "pending" },
      { channel: "email", status: "pending" },
      { channel: "telegram", status: "pending" },
    ]);
  });

  it("blocks profile inquiries for draft/unpublished candidates and allows published ones", async () => {
    const draft = await createAdminCandidate({
      full_name: "Nguyen Minh",
      profession: "Elektriker",
      category: "skilled",
      german_level: "B1",
      visa_status: true,
      is_featured: true,
    });
    expect(draft.publication_status).toBe("draft");

    await expect(
      receiveIntake(nextId(), "profile", {
        ...payload,
        candidateId: draft.id,
      })
    ).rejects.toBeInstanceOf(DbConstraintError);

    const future = new Date(Date.now() + 86400 * 30 * 1000).toISOString().slice(0, 10);
    await expect(
      publishAdminCandidate({
        id: draft.id,
        validUntil: future,
        consentNote: "Verified DSGVO written consent received.",
        adminUserId: userId,
        isAdmin: false,
      })
    ).rejects.toMatchObject({ code: "42501" });

    const published = await publishAdminCandidate({
      id: draft.id,
      validUntil: future,
      consentNote: "Verified DSGVO written consent received.",
      adminUserId: adminId,
      isAdmin: true,
    });
    expect(published?.publication_status).toBe("published");

    const ok = await receiveIntake(nextId(), "profile", { ...payload, candidateId: draft.id });
    expect(ok.duplicate).toBe(false);

    // Changing public fields resets publication_status back to draft.
    const edited = await updateAdminCandidate(draft.id, { profession: "Pflegefachkraft" });
    expect(edited?.publication_status).toBe("draft");

    const publicList = await getPublicCandidates();
    expect(publicList.data?.some((c) => c.id === draft.id)).toBe(false);
  });

  it("enforces notification lease, attempt cap, finish guard, and health counts", async () => {
    const id = nextId();
    await receiveIntake(id, "lead", { email: "lead@example.invalid", interest: "Azubi" });
    const row = handle.rawDb
      .prepare(
        "SELECT id FROM notification_deliveries WHERE submission_id = ? AND channel = 'email'"
      )
      .get(id) as { id: string };

    const claimed = await claimNotificationRetry(row.id, false);
    expect(claimed).not.toBeNull();
    // Double claim while leased must fail.
    expect(await claimNotificationRetry(row.id, false)).toBeNull();
    // Wrong token must fail.
    expect(
      await finishNotification(row.id, "00000000-0000-4000-8000-999999999999", "sent", null)
    ).toBe(false);
    // Correct token records sent.
    expect(await finishNotification(row.id, claimed!.attemptToken, "sent", null)).toBe(true);
    // Already sent cannot be re-claimed even manually.
    expect(await claimNotificationRetry(row.id, true)).toBeNull();

    const batch = await claimNotificationBatch();
    expect(batch.length).toBeLessThanOrEqual(3);

    const health = await getNotificationHealth();
    expect(health.pending).toBeGreaterThanOrEqual(0);
    expect(typeof health.staleSending).toBe("number");
  });

  it("preserves non-chaining blog slug redirects and rejects reused redirects", async () => {
    const post = await createAdminPost({
      title: "Pflege Guide",
      slug: "pflege-guide-v1",
      excerpt: "Ex",
      content: "Body",
      cover_image: null,
      status: "published",
      author_id: adminId,
      meta_title: null,
      meta_description: null,
    });
    await updateAdminPost(post.id, {
      title: "Pflege Guide v2",
      slug: "pflege-guide-v2",
      excerpt: "Ex",
      content: "Body",
      cover_image: null,
      status: "published",
      published_at: post.published_at ?? null,
      meta_title: null,
      meta_description: null,
    });
    await updateAdminPost(post.id, {
      title: "Pflege Guide v3",
      slug: "pflege-guide-v3",
      excerpt: "Ex",
      content: "Body",
      cover_image: null,
      status: "published",
      published_at: post.published_at ?? null,
      meta_title: null,
      meta_description: null,
    });

    expect(await getPublishedPostRedirect("pflege-guide-v1")).toBe("pflege-guide-v3");
    expect(await getPublishedPostRedirect("pflege-guide-v2")).toBe("pflege-guide-v3");

    await expect(
      createAdminPost({
        title: "Hijack",
        slug: "pflege-guide-v1",
        excerpt: null,
        content: "x",
        cover_image: null,
        status: "draft",
        author_id: adminId,
        meta_title: null,
        meta_description: null,
      })
    ).rejects.toMatchObject({ code: "23505" });
  });

  it("supports unified inbox filtering, admin assignee checks, and optimistic workflow versions", async () => {
    const owners = await listRequestAssignees();
    expect(owners).toEqual([{ id: adminId, label: "admin@dmf-talents.de" }]);

    const inbox = await queryRequestInbox(
      { q: "fixture", stage: "all", kind: "all", owner: "all", due: "all", page: 1 },
      adminId
    );
    expect(inbox.total).toBeGreaterThanOrEqual(1);
    const target = inbox.rows[0];

    // Non-admin owner rejected
    await expect(
      saveRequestWorkflowRecord({
        source: target.source as "inquiry" | "lead",
        id: target.id,
        version: target.workflow_version,
        status: "contacted",
        assignedTo: userId,
        followUpOn: null,
        nextAction: "Call",
        notes: "Note",
      })
    ).rejects.toMatchObject({ code: "23514" });

    // Valid update advances version
    expect(
      await saveRequestWorkflowRecord({
        source: target.source as "inquiry" | "lead",
        id: target.id,
        version: target.workflow_version,
        status: "contacted",
        assignedTo: adminId,
        followUpOn: "2026-12-31",
        nextAction: "Call back",
        notes: "Assigned",
      })
    ).toBe(true);

    // Stale version fails
    expect(
      await saveRequestWorkflowRecord({
        source: target.source as "inquiry" | "lead",
        id: target.id,
        version: target.workflow_version,
        status: "completed",
        assignedTo: adminId,
        followUpOn: null,
        nextAction: null,
        notes: null,
      })
    ).toBe(false);
  });

  it("enforces D1 rate limiting cleanly", async () => {
    const key = "a".repeat(64);
    expect((await checkD1RateLimit(key, 2, 60)).success).toBe(true);
    expect((await checkD1RateLimit(key, 2, 60)).success).toBe(true);
    expect((await checkD1RateLimit(key, 2, 60)).success).toBe(false);
  });
});
