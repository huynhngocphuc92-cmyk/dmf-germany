import { beforeEach, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const mock = vi.hoisted(() => ({
  signIn: vi.fn(),
  destroySession: vi.fn(),
  getSessionUserFromRequest: vi.fn(),
  redirect: vi.fn(),
}));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/auth/service", () => ({
  signInWithPassword: mock.signIn,
}));
vi.mock("@/lib/auth/session", () => ({
  SESSION_COOKIE_NAME: "dmf_session",
  destroyCurrentSession: mock.destroySession,
  getSessionUser: mock.getSessionUserFromRequest,
  getSessionUserFromRequest: mock.getSessionUserFromRequest,
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/navigation", () => ({ redirect: mock.redirect }));

import { login } from "@/app/login/actions";
import { updateSession } from "@/lib/auth/middleware";

beforeEach(() => {
  vi.resetAllMocks();
  mock.signIn.mockResolvedValue({
    user: { id: "ordinary", role: "user", is_anonymous: false, app_metadata: { role: "user" } },
    errorCode: null,
  });
  mock.destroySession.mockResolvedValue(undefined);
  mock.getSessionUserFromRequest.mockResolvedValue({
    id: "ordinary",
    role: "user",
    is_anonymous: false,
    app_metadata: { role: "user" },
  });
});

it("signs a non-admin out after password login instead of entering admin", async () => {
  const form = new FormData();
  form.set("email", "fixture@example.invalid");
  form.set("password", "fixture-password");
  expect(await login(form)).toHaveProperty("error");
  expect(mock.destroySession).toHaveBeenCalledOnce();
  expect(mock.redirect).not.toHaveBeenCalled();
});

it("does not bounce a non-admin from login back to admin", async () => {
  const denied = await updateSession(
    new NextRequest("http://localhost/admin", { headers: { cookie: "dmf_session=abc" } })
  );
  expect(denied.headers.get("location")).toBe("http://localhost/login");
  const loginPage = await updateSession(
    new NextRequest("http://localhost/login", { headers: { cookie: "dmf_session=abc" } })
  );
  expect(loginPage.headers.get("location")).toBeNull();
});

it("preserves admin login navigation", async () => {
  mock.getSessionUserFromRequest.mockResolvedValue({
    id: "admin",
    role: "admin",
    is_anonymous: false,
    app_metadata: { role: "admin" },
  });
  const result = await updateSession(
    new NextRequest("http://localhost/login", { headers: { cookie: "dmf_session=abc" } })
  );
  expect(result.headers.get("location")).toBe("http://localhost/admin");
});
