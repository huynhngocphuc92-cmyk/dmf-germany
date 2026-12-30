import { afterAll, beforeAll, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
import { createTestD1 } from "./helpers/d1-test";
import { setTestD1 } from "@/lib/db/d1";
import { saveChatSession } from "@/lib/db/intake";
import {
  createAdminCandidate,
  getPublicCandidates,
  publishAdminCandidate,
} from "@/lib/db/candidates";
import { createSessionRecord } from "@/lib/auth/session";
import { isAdminUser } from "@/lib/auth/admin-policy";
import { NextRequest } from "next/server";
import { getSessionUserFromRequest, SESSION_COOKIE_NAME } from "@/lib/auth/session";

let handle: ReturnType<typeof createTestD1>;
const adminId = "00000000-0000-4000-8000-000000000001";
const ordinaryId = "00000000-0000-4000-8000-000000000002";
const tokenA = "a".repeat(64);
const tokenB = "b".repeat(64);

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
    .run(ordinaryId, "student@example.invalid", new Date().toISOString());
  handle.rawDb
    .prepare(
      "INSERT INTO chat_sessions (id, session_id, messages) VALUES (?, 'legacy-session', '[]')"
    )
    .run("00000000-0000-4000-8000-000000000099");
});

afterAll(() => {
  setTestD1(null);
  handle?.close();
});

it("never exposes private candidate columns or draft rows publicly", async () => {
  const draft = await createAdminCandidate({
    full_name: "Private Candidate",
    profession: "Elektriker",
    email: "secret@example.invalid",
    phone: "+84123456789",
    category: "skilled",
    german_level: "B1",
    is_featured: true,
    visa_status: true,
  });
  expect((await getPublicCandidates()).data).toEqual([]);

  const future = new Date(Date.now() + 86400 * 30 * 1000).toISOString().slice(0, 10);
  await publishAdminCandidate({
    id: draft.id,
    validUntil: future,
    consentNote: "Signed written DSGVO publication consent verified.",
    adminUserId: adminId,
    isAdmin: true,
  });

  const rows = (await getPublicCandidates()).data ?? [];
  expect(rows).toHaveLength(1);
  expect(rows[0]).not.toHaveProperty("full_name");
  expect(rows[0]).not.toHaveProperty("email");
  expect(rows[0]).not.toHaveProperty("phone");
});

it("binds chat updates to owner_token_hash and blocks claiming legacy sessions", async () => {
  expect(
    await saveChatSession({
      sessionId: "owned-session",
      ownerToken: tokenA,
      messages: [{ role: "user", content: "first" }],
    })
  ).toBe(true);
  expect(
    await saveChatSession({
      sessionId: "owned-session",
      ownerToken: tokenA,
      messages: [{ role: "user", content: "owner-update" }],
    })
  ).toBe(true);
  expect(
    await saveChatSession({
      sessionId: "owned-session",
      ownerToken: tokenB,
      messages: [{ role: "user", content: "attacker-update" }],
    })
  ).toBe(false);
  expect(
    await saveChatSession({
      sessionId: "legacy-session",
      ownerToken: tokenB,
      messages: [{ role: "user", content: "claim-attempt" }],
    })
  ).toBe(false);
});

it("honors immediate admin role revocation without waiting for session expiry", async () => {
  const { rawToken } = await createSessionRecord(adminId);
  const req = new NextRequest("https://www.dmf-talents.de/admin", {
    headers: { cookie: `${SESSION_COOKIE_NAME}=${rawToken}` },
  });
  const activeUser = await getSessionUserFromRequest(req);
  expect(isAdminUser(activeUser)).toBe(true);

  handle.rawDb.prepare("UPDATE users SET role = 'user' WHERE id = ?").run(adminId);
  const revokedUser = await getSessionUserFromRequest(req);
  expect(isAdminUser(revokedUser)).toBe(false);

  handle.rawDb.prepare("UPDATE users SET role = 'admin' WHERE id = ?").run(adminId);
});
