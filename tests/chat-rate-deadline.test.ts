import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const mocks = vi.hoisted(() => ({ checkD1RateLimit: vi.fn() }));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/db/d1-rate-limit-bridge", () => ({
  isD1Configured: () => true,
  sha256Hex: async (s: string) => s.padEnd(64, "0").slice(0, 64),
  checkD1RateLimit: mocks.checkD1RateLimit,
}));
vi.mock("@/lib/auth/admin", () => ({ requireAdmin: vi.fn() }));
vi.mock("@/lib/auth/admin-http", () => ({ adminAuthorizationResponse: vi.fn() }));
import { POST } from "@/app/api/chat/route";

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubEnv("APP_ENV", "test");
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});
const request = () =>
  new NextRequest("https://example.invalid/api/chat", {
    method: "POST",
    body: JSON.stringify({ message: "Kosten", language: "de" }),
  });

describe("shared limiter deadline on public guided chat", () => {
  it("fails closed within 3 seconds when D1 rate limiter hangs", async () => {
    mocks.checkD1RateLimit.mockImplementation(() => new Promise(() => {}));
    const result = POST(request());
    await vi.advanceTimersByTimeAsync(0);
    expect(mocks.checkD1RateLimit).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(3000);
    const response = await result;
    expect(response.status).toBe(503);
    expect(await response.json()).not.toHaveProperty("message");
    expect(vi.getTimerCount()).toBe(0);
  });

  it("requires a valid shared limiter success before returning a guided answer", async () => {
    mocks.checkD1RateLimit.mockResolvedValue({ success: true, remaining: 19, resetIn: 60 });
    const response = await POST(request());
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      mode: "guided",
      provider: "guided_engine",
      usage: { inputTokens: 0, outputTokens: 0 },
    });
    expect(mocks.checkD1RateLimit).toHaveBeenCalledWith(expect.any(String), 20, 60);
    expect(vi.getTimerCount()).toBe(0);
  });
});
