import { readJsonBody } from "@/lib/intake/body";
import { DbConstraintError } from "@/lib/db/d1";
import { acceptIntake } from "@/lib/intake/route";
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  receiveIntake: vi.fn(),
  rate: vi.fn(),
  after: vi.fn(),
  dispatch: vi.fn(),
}));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/db/intake", () => ({
  receiveIntake: mocks.receiveIntake,
}));
vi.mock("@/lib/rate-limit", () => ({
  checkRateLimit: mocks.rate,
  getClientIp: () => "fixture",
  RATE_LIMITS: { CONTACT: { limit: 5, windowSeconds: 60 } },
}));
vi.mock("next/server", async (original) => ({
  ...(await original<typeof import("next/server")>()),
  after: mocks.after,
}));
vi.mock("@/lib/intake/notifications", () => ({ dispatchSubmission: mocks.dispatch }));

const body = {
  name: "Test Employer",
  email: "test@example.invalid",
  message: "We need two qualified staff.",
  privacy: true,
};
const id = "10000000-0000-4000-8000-000000000001";
function request(value: unknown = body, key = id) {
  return new NextRequest("http://localhost/api/contact", {
    method: "POST",
    headers: { "Idempotency-Key": key },
    body: JSON.stringify(value),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.rate.mockResolvedValue({ success: true, remaining: 4, resetIn: 60 });
  mocks.receiveIntake.mockResolvedValue({ duplicate: false });
});

describe("durable request acceptance", () => {
  it("does not report success or schedule a notification when persistence fails", async () => {
    mocks.receiveIntake.mockRejectedValue(new Error("D1 offline"));
    const result = await acceptIntake(request(), "contact");
    expect(result.status).toBe(503);
    expect((await result.json()).success).toBe(false);
    expect(mocks.after).not.toHaveBeenCalled();
  });

  it("acknowledges a durable write before dispatch; pending jobs survive a provider failure", async () => {
    const result = await acceptIntake(request(), "contact");
    expect(result.status).toBe(200);
    expect(await result.json()).toMatchObject({ saved: true, success: true, duplicate: false });
    expect(mocks.after).toHaveBeenCalledOnce();
    expect(mocks.dispatch).not.toHaveBeenCalled();
    await mocks.after.mock.calls[0][0]();
    expect(mocks.dispatch).toHaveBeenCalledWith(id);
  });

  it("does not dispatch again for an identical retry", async () => {
    mocks.receiveIntake.mockResolvedValue({ duplicate: true });
    expect((await acceptIntake(request(), "contact")).status).toBe(200);
    expect(mocks.after).not.toHaveBeenCalled();
  });

  it("rejects conflicting reuse, unavailable profiles and backend failures", async () => {
    for (const [code, status] of [
      ["23505", 409],
      ["P0002", 400],
      ["22023", 503],
    ] as const) {
      mocks.receiveIntake.mockRejectedValue(new DbConstraintError(code, "constraint"));
      expect((await acceptIntake(request(), "contact")).status).toBe(status);
    }
  });

  it("validates consent, body, profile IDs and idempotency IDs before persistence", async () => {
    for (const req of [
      request({ ...body, privacy: false }),
      request({ ...body, type: "profile", candidateCode: "FAKE" }),
      request(body, "invalid"),
    ])
      expect((await acceptIntake(req, "contact")).status).toBe(400);
    expect(mocks.receiveIntake).not.toHaveBeenCalled();
  });

  it("returns retry guidance when the shared limit is exhausted", async () => {
    mocks.rate.mockResolvedValue({ success: false, resetIn: 25 });
    const result = await acceptIntake(request(), "contact");
    expect(result.status).toBe(429);
    expect(result.headers.get("retry-after")).toBe("25");
    expect(mocks.receiveIntake).not.toHaveBeenCalled();
  });

  it("fails closed when the limiter is unavailable", async () => {
    mocks.rate.mockRejectedValue(new Error("offline"));
    expect((await acceptIntake(request(), "contact")).status).toBe(503);
    expect(mocks.receiveIntake).not.toHaveBeenCalled();
  });
});

it("bounds chunked bodies without trusting content-length", async () => {
  let cancelled = false;
  const stream = new ReadableStream({
    start(controller) {
      controller.enqueue(new Uint8Array(100));
    },
    cancel() {
      cancelled = true;
    },
  });
  const req = new Request("http://localhost", {
    method: "POST",
    body: stream,
    duplex: "half",
  } as RequestInit);
  await expect(readJsonBody(req, 32)).rejects.toMatchObject({ status: 413 });
  expect(cancelled).toBe(true);
});

it("accepts hiring intent and profile context without allowing an owner or status to be forged", async () => {
  const result = await acceptIntake(
    request({
      ...body,
      company: "Fixture Works",
      service: "azubi",
      headcount: 2,
      candidateId: id,
      sourcePath: "/services/azubi",
      campaign: { source: "fixture" },
      assignedTo: id,
      status: "completed",
    }),
    "hiring"
  );
  expect(result.status).toBe(200);
  expect(await result.json()).toMatchObject({ requestId: id, saved: true });
  expect(mocks.receiveIntake).toHaveBeenCalledWith(
    id,
    "profile",
    expect.objectContaining({
      requestPurpose: "hiring",
      company: "Fixture Works",
      service: "azubi",
      candidateId: id,
      headcount: 2,
      sourcePath: "/services/azubi",
    })
  );
  expect(mocks.receiveIntake.mock.calls[0][2]).not.toHaveProperty("assignedTo");
  expect(mocks.receiveIntake.mock.calls[0][2]).not.toHaveProperty("status");
});
