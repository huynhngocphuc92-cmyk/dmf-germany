import {
  deliverNotification,
  dispatchNotification,
  dispatchNotificationBatch,
} from "@/lib/intake/notifications";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  send: vi.fn(),
  claimRetry: vi.fn(),
  claimBatch: vi.fn(),
  finish: vi.fn(),
  listPending: vi.fn(),
}));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/email/transporter", () => ({
  getMailTransporter: () => ({ sendMail: mocks.send }),
}));
vi.mock("@/lib/db/intake", () => ({
  claimNotificationRetry: mocks.claimRetry,
  claimNotificationBatch: mocks.claimBatch,
  finishNotification: mocks.finish,
  listPendingNotificationIdsForSubmission: mocks.listPending,
}));

const job = {
  id: "10000000-0000-4000-8000-000000000001",
  attemptToken: "20000000-0000-4000-8000-000000000001",
  channel: "email" as const,
  kind: "contact" as const,
  payload: {
    email: "test@example.invalid",
    name: "<img src=x onerror=alert(1)>",
    message: "<script>bad</script>",
  },
};

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("VERCEL_ENV", "production");
  vi.stubEnv("SMTP_USER", "from@example.invalid");
  vi.stubEnv("CONTACT_EMAIL", "admin@example.invalid");
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

it("does not send from preview even with production-like credentials present", async () => {
  vi.stubEnv("VERCEL_ENV", "preview");
  expect(await deliverNotification(job)).toEqual({ status: "skipped", error: "non_production" });
  expect(mocks.send).not.toHaveBeenCalled();
});
it("records a failed delivery, without including provider secrets in its error", async () => {
  mocks.send.mockRejectedValue(new Error("SMTP password=SECRET"));
  expect(await deliverNotification(job)).toEqual({
    status: "failed",
    error: "provider_unavailable",
  });
});
it("escapes customer text and uses the configured recipient", async () => {
  mocks.send.mockResolvedValue({ accepted: ["admin@example.invalid"] });
  expect((await deliverNotification(job)).status).toBe("sent");
  const sent = mocks.send.mock.calls[0][0];
  expect(sent.html).not.toContain("<script>");
  expect(sent.html).toContain("&lt;script&gt;");
  expect(sent.to.address).toBe("admin@example.invalid");
});
it("resolves sender address from SMTP_FROM or CONTACT_EMAIL when SMTP_USER is a token user like resend", async () => {
  vi.stubEnv("SMTP_USER", "resend");
  vi.stubEnv("CONTACT_EMAIL", "contact@dmf-talents.de");
  mocks.send.mockResolvedValue({ accepted: ["contact@dmf-talents.de"] });
  expect((await deliverNotification(job)).status).toBe("sent");
  expect(mocks.send.mock.calls[0][0].from.address).toBe("contact@dmf-talents.de");

  vi.stubEnv("SMTP_FROM", "noreply@dmf-talents.de");
  expect((await deliverNotification(job)).status).toBe("sent");
  expect(mocks.send.mock.calls[1][0].from.address).toBe("noreply@dmf-talents.de");
});
it("treats missing configuration as skipped, not sent", async () => {
  vi.stubEnv("TELEGRAM_BOT_TOKEN", "");
  expect(await deliverNotification({ ...job, channel: "telegram" })).toEqual({
    status: "skipped",
    error: "telegram_not_configured",
  });
});
it("retires old Telegram jobs even when legacy credentials remain", async () => {
  vi.stubEnv("TELEGRAM_BOT_TOKEN", "fixture");
  vi.stubEnv("TELEGRAM_CHAT_ID", "fixture");
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response('{"ok":false}', { status: 200 })));
  expect((await deliverNotification({ ...job, channel: "telegram" })).status).toBe("skipped");
  expect(fetch).not.toHaveBeenCalled();
  expect(mocks.send).not.toHaveBeenCalled();
});
it("does not dispatch a job already claimed by another request", async () => {
  mocks.claimRetry.mockResolvedValue(null);
  await dispatchNotification(job.id);
  expect(mocks.send).not.toHaveBeenCalled();
});
it("stores the channel result against the matching lease token", async () => {
  mocks.claimRetry.mockResolvedValue(job);
  mocks.finish.mockResolvedValue(true);
  mocks.send.mockResolvedValue({ accepted: ["admin@example.invalid"] });
  await dispatchNotification(job.id);
  expect(mocks.finish).toHaveBeenCalledWith(job.id, job.attemptToken, "sent", null);
});
it("does not confuse acceptance of another address with delivery to the intended recipient", async () => {
  mocks.send.mockResolvedValue({
    accepted: ["someone-else@example.invalid"],
    rejected: ["admin@example.invalid"],
  });
  expect(await deliverNotification(job)).toEqual({ status: "failed", error: "smtp_rejected" });
  mocks.send.mockResolvedValue({ accepted: [{ address: "ADMIN@example.invalid" }] });
  expect((await deliverNotification(job)).status).toBe("sent");
});
it("treats timeout after possible acceptance as ambiguous failure, preserving a stable message id", async () => {
  mocks.send.mockRejectedValueOnce(
    Object.assign(new Error("connection lost after DATA"), { code: "ETIMEDOUT" })
  );
  expect((await deliverNotification(job)).status).toBe("failed");
  mocks.send.mockResolvedValueOnce({ accepted: ["admin@example.invalid"] });
  await deliverNotification({ ...job, attemptToken: "30000000-0000-4000-8000-000000000001" });
  expect(mocks.send.mock.calls[0][0].messageId).toBe(mocks.send.mock.calls[1][0].messageId);
});
it("reports an expired or superseded completion as an error instead of success", async () => {
  mocks.claimRetry.mockResolvedValue(job);
  mocks.finish.mockResolvedValue(false);
  mocks.send.mockResolvedValue({ accepted: ["admin@example.invalid"] });
  await expect(dispatchNotification(job.id)).rejects.toThrow("could not be recorded");
});
it("blocks preview batch processing before accessing the database", async () => {
  vi.stubEnv("VERCEL_ENV", "preview");
  await expect(dispatchNotificationBatch()).rejects.toThrow("Notification worker disabled");
  expect(mocks.claimBatch).not.toHaveBeenCalled();
});
it("finishes independent jobs even if another completion cannot be recorded", async () => {
  const other = { ...job, id: "30000000-0000-4000-8000-000000000001" };
  mocks.claimBatch.mockResolvedValue([job, other]);
  mocks.finish.mockImplementation(async (id: string) => id !== job.id);
  mocks.send.mockResolvedValue({ accepted: ["admin@example.invalid"] });
  expect(await dispatchNotificationBatch()).toEqual({
    processed: 2,
    sent: 1,
    failed: 0,
    skipped: 0,
    errors: 1,
  });
  expect(mocks.send).toHaveBeenCalledTimes(2);
});
it("does not consume queued jobs when a local delivery runner is disabled", async () => {
  vi.stubEnv("VERCEL_ENV", "development");
  vi.stubEnv("NOTIFICATION_DELIVERY", "");
  await expect(dispatchNotificationBatch()).rejects.toThrow("Notification worker disabled");
  expect(mocks.claimBatch).not.toHaveBeenCalled();
});
it("routes appointment requests to the team and sends a receipt without a second booking link", async () => {
  const payload = { ...job.payload, sourcePath: "/termin" };
  mocks.send
    .mockResolvedValueOnce({ accepted: ["admin@example.invalid"] })
    .mockResolvedValueOnce({ accepted: [payload.email] });
  expect((await deliverNotification({ ...job, payload })).status).toBe("sent");
  expect(mocks.send.mock.calls[0][0]).toMatchObject({
    subject: "Terminanfrage für Umit Elezov",
    to: { address: "admin@example.invalid" },
    replyTo: { address: payload.email },
  });
  expect((await deliverNotification({ ...job, payload, channel: "auto_reply" })).status).toBe(
    "sent"
  );
  const receipt = mocks.send.mock.calls[1][0];
  expect(receipt.to.address).toBe(payload.email);
  expect(receipt.html).toContain("erst nach unserer Bestätigung");
  expect(receipt.html).not.toMatch(/calendly|\/termin|<img src=x/i);
});
it("uses a dedicated inbox only for appointment notifications when configured", async () => {
  vi.stubEnv("APPOINTMENT_EMAIL", "appointments@example.invalid");
  mocks.send
    .mockResolvedValueOnce({ accepted: ["appointments@example.invalid"] })
    .mockResolvedValueOnce({ accepted: ["admin@example.invalid"] });
  await deliverNotification({ ...job, payload: { ...job.payload, sourcePath: "/termin" } });
  await deliverNotification(job);
  expect(mocks.send.mock.calls.map(([mail]) => mail.to.address)).toEqual([
    "appointments@example.invalid",
    "admin@example.invalid",
  ]);
});
