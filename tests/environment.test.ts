import { afterEach, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
import { validateBuildEnvironment } from "@/lib/env/build";
import { previewBackendAllowed } from "@/lib/env/backend";

afterEach(() => vi.unstubAllEnvs());

it("allows Cloudflare-only builds without Supabase env vars", () => {
  expect(() => validateBuildEnvironment({ NODE_ENV: "production" })).not.toThrow();
});

it("rejects server secrets exposed in browser-prefixed variables", () => {
  expect(() =>
    validateBuildEnvironment({
      NODE_ENV: "test",
      NEXT_PUBLIC_LEAK: "sb_secret_private",
    })
  ).toThrow("server secret");
  expect(() =>
    validateBuildEnvironment({
      NODE_ENV: "test",
      NEXT_PUBLIC_RESEND: "re_123456",
    })
  ).toThrow("server secret");
});

it("blocks preview backend writes unless explicitly opted in", () => {
  expect(previewBackendAllowed({ APP_ENV: "preview" })).toBe(false);
  expect(previewBackendAllowed({ APP_ENV: "preview", INTAKE_TEST_BACKEND: "true" })).toBe(true);
  expect(previewBackendAllowed({ APP_ENV: "production" })).toBe(true);
});
