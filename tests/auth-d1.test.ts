import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));

const cookieJar = new Map<string, string>();
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) =>
      cookieJar.has(name) ? { name, value: cookieJar.get(name)! } : undefined,
    getAll: () => Array.from(cookieJar.entries()).map(([name, value]) => ({ name, value })),
    set: (name: string, value: string, opts?: { maxAge?: number }) => {
      if (opts?.maxAge === 0 || value === "") cookieJar.delete(name);
      else cookieJar.set(name, value);
    },
  }),
}));

import { hash as bcryptHash } from "bcryptjs";
import { NextRequest } from "next/server";
import { createTestD1 } from "./helpers/d1-test";
import { setTestD1, sha256Hex } from "@/lib/db/d1";
import { hashPassword, PBKDF2_ITERATIONS, verifyPassword } from "@/lib/auth/password";
import {
  consumeAuthToken,
  requestPasswordReset,
  signInWithPassword,
  signUpWithPassword,
  updateUserMetadata,
  updateUserPassword,
} from "@/lib/auth/service";
import {
  createSessionRecord,
  deleteOtherUserSessions,
  getSessionUserFromRequest,
  SESSION_COOKIE_NAME,
} from "@/lib/auth/session";

let handle: ReturnType<typeof createTestD1>;

beforeAll(() => {
  handle = createTestD1();
  setTestD1(handle.d1);
});

beforeEach(() => {
  cookieJar.clear();
});

afterAll(() => {
  setTestD1(null);
  handle?.close();
});

it("hashes and verifies passwords using Workers-safe PBKDF2-SHA256 (100k iterations)", async () => {
  expect(PBKDF2_ITERATIONS).toBe(100_000);
  const hash = await hashPassword("SuperSecret!2026");
  expect(hash.startsWith("pbkdf2_sha256$100000$")).toBe(true);
  expect(await verifyPassword("SuperSecret!2026", hash)).toBe(true);
  expect(await verifyPassword("WrongPassword", hash)).toBe(false);
  expect(await verifyPassword("anything", null)).toBe(false);
});

it("supports signup, login, session revocation, password reset, and metadata updates", async () => {
  const { user, error } = await signUpWithPassword({
    email: "employer@example.invalid",
    password: "StrongPassword123",
    accountType: "employer",
    userMetadata: { company_name: "Klinikum Berlin" },
    nextPath: "/fuer-arbeitgeber/datenraum",
  });
  expect(error).toBeNull();
  expect(user?.email).toBe("employer@example.invalid");
  expect(cookieJar.has(SESSION_COOKIE_NAME)).toBe(true);

  const loginOk = await signInWithPassword("employer@example.invalid", "StrongPassword123");
  expect(loginOk.errorCode).toBeNull();
  expect(loginOk.user?.id).toBe(user!.id);

  const loginBad = await signInWithPassword("employer@example.invalid", "WrongPass999");
  expect(loginBad.errorCode).toBe("invalid_credentials");

  const s1 = await createSessionRecord(user!.id);
  const s2 = await createSessionRecord(user!.id);
  const req1 = new NextRequest("https://www.dmf-talents.de/fuer-arbeitgeber/datenraum", {
    headers: { cookie: `${SESSION_COOKIE_NAME}=${s1.rawToken}` },
  });
  expect((await getSessionUserFromRequest(req1))?.id).toBe(user!.id);

  await deleteOtherUserSessions(user!.id, s1.rawToken);
  expect((await getSessionUserFromRequest(req1))?.id).toBe(user!.id);
  const req2 = new NextRequest("https://www.dmf-talents.de/fuer-arbeitgeber/datenraum", {
    headers: { cookie: `${SESSION_COOKIE_NAME}=${s2.rawToken}` },
  });
  expect(await getSessionUserFromRequest(req2)).toBeNull();

  const updated = await updateUserMetadata(user!.id, { city: "Berlin" });
  expect(updated?.user_metadata.company_name).toBe("Klinikum Berlin");
  expect(updated?.user_metadata.city).toBe("Berlin");

  // Password reset token is single-use
  expect((await requestPasswordReset("employer@example.invalid")).success).toBe(true);
  expect((await requestPasswordReset("nonexistent@example.invalid")).success).toBe(true);
  const rawToken = "f".repeat(64);
  const tokenHash = await sha256Hex(rawToken);
  handle.rawDb
    .prepare(
      "INSERT INTO auth_tokens (id, user_id, token_hash, token_type, expires_at) VALUES (?, ?, ?, 'password_reset', ?)"
    )
    .run(
      "00000000-0000-4000-8000-000000000101",
      user!.id,
      tokenHash,
      new Date(Date.now() + 3600_000).toISOString()
    );

  const consumed = await consumeAuthToken(rawToken, "password_reset");
  expect(consumed?.user.id).toBe(user!.id);
  expect(consumed?.tokenType).toBe("password_reset");
  expect(await consumeAuthToken(rawToken, "password_reset")).toBeNull();

  expect(await updateUserPassword(user!.id, "BrandNewPass!2026")).toBe(true);
  expect(
    (await signInWithPassword("employer@example.invalid", "StrongPassword123")).errorCode
  ).toBe("invalid_credentials");
  expect(
    (await signInWithPassword("employer@example.invalid", "BrandNewPass!2026")).errorCode
  ).toBeNull();
});

it("accepts a migrated bcrypt credential and preserves the verified admin role", async () => {
  const password = "Synthetic-Migration-Test";
  const encoded = (await bcryptHash(password, 10)).replace("$2b$", "$2a$");
  const userId = crypto.randomUUID();
  const email = "migrated@example.invalid";
  handle.rawDb
    .prepare(
      "INSERT INTO users (id,email,password_hash,role,account_type,email_confirmed_at) VALUES (?,?,?,'admin','admin',?)"
    )
    .run(userId, email, encoded, new Date().toISOString());
  expect((await signInWithPassword(email, "wrong")).user).toBeNull();
  const login = await signInWithPassword(email, password);
  expect(login.user).toMatchObject({ id: userId, role: "admin" });
  expect(login.user).not.toHaveProperty("password_hash");
  expect(cookieJar.has(SESSION_COOKIE_NAME)).toBe(true);
});
