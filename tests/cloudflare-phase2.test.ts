import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { extractTurnstileToken, verifyTurnstileToken } from "@/lib/cloudflare/turnstile";

const intakeMocks = vi.hoisted(() => ({
  receiveIntake: vi.fn(),
  rate: vi.fn(),
  after: vi.fn(),
  dispatch: vi.fn(),
}));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/db/intake", () => ({
  receiveIntake: intakeMocks.receiveIntake,
}));
vi.mock("@/lib/rate-limit", () => ({
  checkRateLimit: intakeMocks.rate,
  getClientIp: () => "203.0.113.10",
  RATE_LIMITS: { CONTACT: { limit: 5, windowSeconds: 60 } },
}));
vi.mock("next/server", async (original) => ({
  ...(await original<typeof import("next/server")>()),
  after: intakeMocks.after,
}));
vi.mock("@/lib/intake/notifications", () => ({ dispatchSubmission: intakeMocks.dispatch }));

import { acceptIntake } from "@/lib/intake/route";

describe("Cloudflare Turnstile verification", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    intakeMocks.rate.mockResolvedValue({ success: true, remaining: 4, resetIn: 60 });
    intakeMocks.receiveIntake.mockResolvedValue({ duplicate: false });
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it("skips Turnstile verification outside production when TURNSTILE_SECRET is unset", async () => {
    vi.stubEnv("APP_ENV", "");
    vi.stubEnv("VERCEL_ENV", "");
    vi.stubEnv("TURNSTILE_SECRET", "");

    await expect(verifyTurnstileToken({ token: "", expectedAction: "contact" })).resolves.toEqual({
      ok: true,
    });
  });

  it("fails closed in production when secret or hostnames are missing or Siteverify rejects", async () => {
    vi.stubEnv("APP_ENV", "production");
    vi.stubEnv("TURNSTILE_SECRET", "");
    vi.stubEnv("TURNSTILE_HOSTNAMES", "www.dmf-talents.de");

    await expect(
      verifyTurnstileToken({ token: "valid-token", expectedAction: "contact" })
    ).resolves.toEqual({ ok: false, reason: "invalid_input" });

    vi.stubEnv("TURNSTILE_SECRET", "turnstile-secret-fixture");
    vi.stubEnv("TURNSTILE_HOSTNAMES", "");
    await expect(
      verifyTurnstileToken({ token: "valid-token", expectedAction: "contact" })
    ).resolves.toEqual({ ok: false, reason: "invalid_input" });

    vi.stubEnv("TURNSTILE_HOSTNAMES", "www.dmf-talents.de,dmf-talents.de");
    await expect(
      verifyTurnstileToken({ token: "x".repeat(2049), expectedAction: "contact" })
    ).resolves.toEqual({ ok: false, reason: "invalid_input" });

    // Network outage fails closed
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("timeout")));
    await expect(
      verifyTurnstileToken({ token: "tok", expectedAction: "contact" })
    ).resolves.toEqual({ ok: false, reason: "siteverify_error" });

    // Wrong action / hostname / success=false all fail closed
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValueOnce(
          new Response(
            JSON.stringify({ success: true, action: "hiring", hostname: "www.dmf-talents.de" }),
            { status: 200 }
          )
        )
        .mockResolvedValueOnce(
          new Response(
            JSON.stringify({ success: true, action: "contact", hostname: "evil.example" }),
            { status: 200 }
          )
        )
        .mockResolvedValueOnce(new Response(JSON.stringify({ success: false }), { status: 200 }))
    );

    await expect(
      verifyTurnstileToken({ token: "tok", expectedAction: "contact" })
    ).resolves.toEqual({ ok: false, reason: "verification_failed" });
    await expect(
      verifyTurnstileToken({ token: "tok", expectedAction: "contact" })
    ).resolves.toEqual({ ok: false, reason: "verification_failed" });
    await expect(
      verifyTurnstileToken({ token: "tok", expectedAction: "contact" })
    ).resolves.toEqual({ ok: false, reason: "verification_failed" });
  });

  it("extracts token and accepts valid Siteverify responses in acceptIntake while stripping token before DB write", async () => {
    vi.stubEnv("APP_ENV", "production");
    vi.stubEnv("TURNSTILE_SECRET", "turnstile-secret-fixture");
    vi.stubEnv("TURNSTILE_HOSTNAMES", "www.dmf-talents.de,dmf-talents.de");

    const fetchMock = vi
      .fn()
      .mockResolvedValue(
        new Response(
          JSON.stringify({ success: true, action: "contact", hostname: "www.dmf-talents.de" }),
          { status: 200 }
        )
      );
    vi.stubGlobal("fetch", fetchMock);

    const id = "20000000-0000-4000-8000-000000000002";
    const missingTokenReq = new NextRequest("https://www.dmf-talents.de/api/contact", {
      method: "POST",
      headers: { "Idempotency-Key": id },
      body: JSON.stringify({
        name: "Max Mustermann",
        email: "max@klinik.de",
        message: "Wir brauchen drei Pflegekraefte.",
        privacy: true,
      }),
    });
    const blocked = await acceptIntake(missingTokenReq, "contact");
    expect(blocked.status).toBe(403);
    expect(intakeMocks.receiveIntake).not.toHaveBeenCalled();

    const validReq = new NextRequest("https://www.dmf-talents.de/api/contact", {
      method: "POST",
      headers: { "Idempotency-Key": id },
      body: JSON.stringify({
        name: "Max Mustermann",
        email: "max@klinik.de",
        message: "Wir brauchen drei Pflegekraefte.",
        privacy: true,
        "cf-turnstile-response": "valid-turnstile-token",
      }),
    });
    expect(extractTurnstileToken({ "cf-turnstile-response": "  abc  " }, validReq)).toBe("abc");

    const accepted = await acceptIntake(validReq, "contact");
    expect(accepted.status).toBe(200);
    expect(intakeMocks.receiveIntake).toHaveBeenCalledTimes(1);
    const dbPayload = intakeMocks.receiveIntake.mock.calls[0][2];
    expect(dbPayload).not.toHaveProperty("cf-turnstile-response");
  });
});
