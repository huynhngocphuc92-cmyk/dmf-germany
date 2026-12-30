import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import type { AppUser } from "@/lib/auth/types";
import type { D1DatabaseLike } from "@/lib/db/d1";
import { createTestD1 } from "./helpers/d1-test";

const mocks = vi.hoisted(() => ({
  getSessionUser: vi.fn<() => Promise<AppUser | null>>(),
  saveChatSession: vi.fn(),
  receiveIntake: vi.fn(),
  dispatch: vi.fn(),
  prepareCount: 0,
}));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/auth/session", () => ({
  getSessionUser: mocks.getSessionUser,
}));
vi.mock("@/lib/db/intake", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/db/intake")>();
  return {
    ...actual,
    saveChatSession: mocks.saveChatSession,
    receiveIntake: mocks.receiveIntake,
  };
});
vi.mock("@/lib/rate-limit", () => ({
  checkRateLimit: async () => ({ success: true }),
  getClientIp: () => "fixture",
  RATE_LIMITS: { API: {}, CONTACT: {} },
}));
vi.mock("@/lib/intake/notifications", () => ({
  dispatchSubmission: mocks.dispatch,
  dispatchNotification: mocks.dispatch,
}));
vi.mock("next/server", async (original) => ({
  ...(await original<typeof import("next/server")>()),
  after: vi.fn(),
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

import { setTestD1 } from "@/lib/db/d1";
import { GET as getChats, POST as saveChat } from "@/app/api/chat/history/route";
import { GET as getLeads, POST as submitLead } from "@/app/api/leads/route";
import * as chats from "@/app/admin/chats/actions";
import * as leads from "@/app/admin/leads/actions";
import {
  getCandidates,
  getCandidate,
  publishCandidate,
  unpublishCandidate,
  updateCandidate,
} from "@/app/admin/candidates/actions";
import { retryNotification } from "@/app/admin/notifications/actions";
import { getDashboardStats } from "@/app/admin/dashboard-actions";
import { getPosts, createPost, deletePost } from "@/app/admin/posts/actions";
import { getInquiries, updateInquiryStatus } from "@/app/admin/requests/actions";
import { getSiteConfigs, updateSiteConfig } from "@/actions/theme-actions";
import { GET as getBlogTopics } from "@/app/api/admin/blog-writer/topics/route";
import { GET as getBlogImages } from "@/app/api/admin/blog-writer/images/route";
import { POST as generateBlog } from "@/app/api/admin/blog-writer/generate/route";

const admin: AppUser = {
  id: "00000000-0000-4000-8000-000000000001",
  email: "admin@example.invalid",
  role: "admin",
  account_type: "admin",
  is_anonymous: false,
  email_confirmed_at: "2026-09-01T00:00:00Z",
  app_metadata: { role: "admin" },
  user_metadata: {},
  created_at: "2026-09-01T00:00:00Z",
};

const nonAdmin: AppUser = {
  ...admin,
  id: "ordinary",
  email: "ordinary@example.invalid",
  role: "user",
  account_type: "student",
  app_metadata: { role: "user" },
};

let fixture: ReturnType<typeof createTestD1>;

beforeEach(() => {
  mocks.prepareCount = 0;
  mocks.getSessionUser.mockReset().mockResolvedValue(null);
  mocks.saveChatSession.mockReset().mockResolvedValue(true);
  mocks.receiveIntake.mockReset().mockResolvedValue({ duplicate: false });
  mocks.dispatch.mockReset();

  fixture = createTestD1();
  fixture.rawDb
    .prepare(
      `INSERT INTO leads (id, email, source, status, created_at, updated_at)
       VALUES ('fixture', 'fixture@example.invalid', 'chatbot', 'new', '2026-09-01T00:00:00Z', '2026-09-01T00:00:00Z')`
    )
    .run();
  fixture.rawDb
    .prepare(
      `INSERT INTO chat_sessions (id, session_id, messages, message_count, created_at, updated_at)
       VALUES ('fixture', 'fixture', '[]', 0, '2026-09-01T00:00:00Z', '2026-09-01T00:00:00Z')`
    )
    .run();
  fixture.rawDb
    .prepare(
      `INSERT INTO candidates (
        id, full_name, profession, experience_years, german_level, visa_status, is_featured,
        email, category, publication_status, created_at, updated_at
      ) VALUES (?, 'Original Name', 'Elektriker', 3, 'B1', 1, 1, 'candidate@example.invalid', 'skilled', 'draft', '2026-09-01T00:00:00Z', '2026-09-01T00:00:00Z')`
    )
    .run(admin.id);

  const tracked: D1DatabaseLike = {
    prepare(sql: string) {
      mocks.prepareCount += 1;
      return fixture.d1.prepare(sql);
    },
    batch: (stmts) => fixture.d1.batch(stmts),
    exec: (sql) => fixture.d1.exec(sql),
  };
  setTestD1(tracked);
});

afterEach(() => {
  setTestD1(null);
  fixture.close();
  vi.unstubAllEnvs();
});

describe.each([
  ["chats", getChats],
  ["leads", getLeads],
] as const)("%s GET", (_name, handler) => {
  it.each([
    ["anonymous", null, 401],
    ["non-admin", nonAdmin, 403],
    ["spoofed metadata", { ...nonAdmin, user_metadata: { role: "admin" } }, 403],
    ["anonymous auth user", { ...admin, is_anonymous: true }, 403],
  ])("denies %s before touching D1", async (_label, user, status) => {
    mocks.getSessionUser.mockResolvedValue(user);
    const response = await handler(new NextRequest("http://localhost/api?limit=1"));
    expect(response.status).toBe(status);
    expect(mocks.prepareCount).toBe(0);
  });

  it("allows a verified administrator and prevents shared caching", async () => {
    mocks.getSessionUser.mockResolvedValue(admin);
    const response = await handler(new NextRequest("http://localhost/api?limit=1"));
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ total: 1, limit: 1, offset: 0 });
    expect(response.headers.get("cache-control")).toContain("no-store");
    expect(mocks.prepareCount).toBeGreaterThan(0);
  });

  it.each(["limit=-1", "limit=101", "limit=1oops", "offset=-1"])(
    "rejects invalid pagination: %s",
    async (query) => {
      mocks.getSessionUser.mockResolvedValue(admin);
      expect((await handler(new NextRequest(`http://localhost/api?${query}`))).status).toBe(400);
      expect(mocks.prepareCount).toBe(0);
    }
  );
});

describe("direct Server Action authorization", () => {
  const actions = [
    () => chats.getChatSessions(),
    () => chats.getChatSession("fixture"),
    () => chats.getChatStats(),
    () => chats.deleteChatSession("fixture"),
    () => chats.analyzeChatSessionWithAI("fixture"),
    () => leads.getLeads(),
    () => leads.getLeadStats(),
    () => leads.updateLeadStatus("fixture", "contacted"),
    () => leads.updateLeadNotes("fixture", "note"),
    () => leads.deleteLead("fixture"),
    () => leads.exportLeadsCSV(),
    () => getCandidates(),
    () => getCandidate("fixture"),
    () =>
      publishCandidate(admin.id, {
        consent: true,
        consent_note: "Fixture consent",
        valid_until: "2999-12-31",
        expected_updated_at: "2026-09-29T00:00:00Z",
      }),
    () => unpublishCandidate(admin.id),
    () => updateCandidate(admin.id, { is_featured: true }),
    () => getDashboardStats(),
    () => retryNotification({}, new FormData()),
    () => getPosts(),
    () =>
      createPost({
        title: "Fixture title",
        slug: "fixture",
        content: "Fixture body",
        status: "draft",
      }),
    () => deletePost("00000000-0000-4000-8000-000000000003"),
    () => getInquiries(),
    () => updateInquiryStatus("00000000-0000-4000-8000-000000000003", "in_progress"),
    () => getSiteConfigs(),
    () => updateSiteConfig("fixture", "value"),
  ];

  it.each([null, nonAdmin])("denies direct private reads/writes for %j", async (user) => {
    mocks.getSessionUser.mockResolvedValue(user);
    vi.spyOn(console, "error").mockImplementation(() => {});
    for (const action of actions) {
      // Some actions return an error result; others reject. Neither may access D1.
      await action().catch(() => undefined);
    }
    expect(mocks.prepareCount).toBe(0);
    expect(mocks.saveChatSession).not.toHaveBeenCalled();
    expect(mocks.receiveIntake).not.toHaveBeenCalled();
    expect(mocks.dispatch).not.toHaveBeenCalled();
    vi.restoreAllMocks();
  });

  it("preserves administrator list and CSV workflows", async () => {
    mocks.getSessionUser.mockResolvedValue(admin);
    const list = await leads.getLeads();
    expect(list).toHaveLength(1);
    expect(list[0].email).toBe("fixture@example.invalid");
    expect(await leads.exportLeadsCSV()).toContain("fixture@example.invalid");
    const session = await chats.getChatSession("fixture");
    expect(session?.session_id).toBe("fixture");
    expect(await leads.updateLeadStatus("fixture", "contacted")).toBe(true);
  });
});

it("preserves anonymous chatbot saves", async () => {
  const response = await saveChat(
    new NextRequest("http://localhost/api/chat/history", {
      method: "POST",
      body: JSON.stringify({ sessionId: "fixture-session", messages: [] }),
    })
  );
  expect(await response.json()).toEqual({ success: true, saved: true });
  expect(response.cookies.get("dmf_chat_owner")?.value).toMatch(/^[a-f0-9]{64}$/);
  expect(response.headers.get("set-cookie")).toContain("HttpOnly");
  expect(mocks.prepareCount).toBe(0);
});

it("uses the HttpOnly owner cookie, ignoring a forged owner in the payload", async () => {
  const cookieToken = "a".repeat(64);
  const response = await saveChat(
    new NextRequest("http://localhost/api/chat/history", {
      method: "POST",
      headers: { cookie: `dmf_chat_owner=${cookieToken}` },
      body: JSON.stringify({
        sessionId: "fixture-session",
        messages: [],
        ownerToken: "b".repeat(64),
      }),
    })
  );
  expect(response.status).toBe(200);
  expect(mocks.saveChatSession).toHaveBeenCalledWith(
    expect.objectContaining({
      sessionId: "fixture-session",
      ownerToken: cookieToken,
    })
  );
});

it("denies an unowned chat update without issuing an ownership cookie", async () => {
  mocks.saveChatSession.mockResolvedValue(false);
  const response = await saveChat(
    new NextRequest("http://localhost/api/chat/history", {
      method: "POST",
      body: JSON.stringify({ sessionId: "known-victim", messages: [] }),
    })
  );
  expect(response.status).toBe(403);
  expect(response.cookies.get("dmf_chat_owner")).toBeUndefined();
});

it("accepts anonymous lead intake through durable D1 persistence", async () => {
  mocks.receiveIntake.mockResolvedValue({ duplicate: false });
  const response = await submitLead(
    new NextRequest("http://localhost/api/leads", {
      method: "POST",
      body: JSON.stringify({ email: "fixture@example.invalid" }),
    })
  );
  expect(await response.json()).toMatchObject({
    success: true,
    accepted: true,
    saved: true,
    duplicate: false,
  });
  expect(mocks.receiveIntake).toHaveBeenCalledWith(expect.any(String), "lead", {
    email: "fixture@example.invalid",
  });
  expect(mocks.prepareCount).toBe(0);
});

it("reports intake persistence failures instead of a false success", async () => {
  mocks.receiveIntake.mockRejectedValue(new Error("PRIVATE_DB_ERROR"));
  const response = await submitLead(
    new NextRequest("http://localhost/api/leads", {
      method: "POST",
      body: JSON.stringify({ email: "fixture@example.invalid" }),
    })
  );
  expect(response.status).toBe(503);
  expect(JSON.stringify(await response.json())).not.toContain("PRIVATE_DB_ERROR");
});

it("rejects malformed public input before persistence", async () => {
  const response = await saveChat(
    new NextRequest("http://localhost/api/chat/history", {
      method: "POST",
      body: JSON.stringify({ sessionId: "fixture", messages: "invalid" }),
    })
  );
  expect(response.status).toBe(400);
  expect(mocks.saveChatSession).not.toHaveBeenCalled();
});

it.each([getBlogTopics, getBlogImages, generateBlog])(
  "blocks direct AI API calls before privileged access",
  async (handler) => {
    mocks.getSessionUser.mockResolvedValue(nonAdmin);
    const response = await handler(
      new NextRequest("http://localhost/api/admin/test", { method: "POST", body: "{}" })
    );
    expect(response.status).toBe(403);
    expect(mocks.prepareCount).toBe(0);
  }
);

it("blocks preview admin mutations against the production backend even for a real admin", async () => {
  vi.stubEnv("VERCEL_ENV", "preview");
  vi.stubEnv("INTAKE_TEST_BACKEND", "false");
  mocks.getSessionUser.mockResolvedValue(admin);
  expect((await updateSiteConfig("fixture", "value")).error).toBeTruthy();
  expect((await getLeads(new NextRequest("http://localhost/api/leads"))).status).toBe(403);
  expect(mocks.prepareCount).toBe(0);
});

it("candidate partial edits preserve omitted fields and cannot set publication state", async () => {
  mocks.getSessionUser.mockResolvedValue(admin);
  const result = await updateCandidate(admin.id, {
    is_featured: false,
    publication_status: "published",
  } as Parameters<typeof updateCandidate>[1]);
  expect(result.success).toBe(true);
  expect(result.data?.is_featured).toBe(false);
  expect(result.data?.full_name).toBe("Original Name");
  expect(result.data?.profession).toBe("Elektriker");
  expect(result.data?.publication_status).toBe("draft");
});
