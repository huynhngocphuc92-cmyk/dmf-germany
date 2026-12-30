import { beforeEach, afterEach, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { generateText, WORKERS_AI_MODEL } from "@/lib/ai/text";
import { getMailTransporter, isMailConfigured } from "@/lib/email/transporter";
import { telegramConfig } from "@/lib/email/routing";
import { deleteAdminImage, uploadAdminImage } from "@/lib/media/admin-images";
import { searchLibraryImages } from "@/lib/blog/library-images";
import { recordEdgeTelemetry } from "@/lib/cloudflare/edge-worker";
import { existsSync } from "node:fs";

const bindings = vi.hoisted(() => ({
  AI: { run: vi.fn() },
  DMF_EMAIL: { send: vi.fn() },
  DMF_PUBLIC_MEDIA: { put: vi.fn(), delete: vi.fn() },
}));
vi.mock("@opennextjs/cloudflare", () => ({ getCloudflareContext: () => ({ env: bindings }) }));
beforeEach(() => {
  vi.resetAllMocks();
  vi.stubEnv("APP_ENV", "production");
  vi.stubEnv("CONTACT_EMAIL", "test@example.invalid");
  vi.stubEnv("OPENROUTER_API_KEY", "legacy");
  vi.stubEnv("SMTP_HOST", "smtp.resend.com");
  vi.stubEnv("SMTP_USER", "resend");
  vi.stubEnv("SMTP_PASSWORD", "legacy");
  vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("Unexpected external request")));
});
afterEach(() => {
  expect(fetch).not.toHaveBeenCalled();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

const messages = [{ role: "user" as const, content: "Synthetic text" }];
it("uses the Workers AI binding for blog and other text with bounded generation", async () => {
  bindings.AI.run.mockResolvedValue({
    response: " answer ",
    usage: { prompt_tokens: 5, completion_tokens: 3 },
  });
  expect(await generateText(messages, { maxTokens: 220 }, "blog")).toEqual({
    text: "answer",
    modelName: WORKERS_AI_MODEL,
    usage: { inputTokens: 5, outputTokens: 3 },
  });
  expect(bindings.AI.run).toHaveBeenCalledWith(
    WORKERS_AI_MODEL,
    expect.objectContaining({ messages, max_tokens: 220 }),
    expect.anything()
  );
  bindings.AI.run.mockResolvedValue({ choices: [{ message: { content: "Done" } }] });
  expect((await generateText(messages)).text).toBe("Done");
});
it("fails locally on empty, failed and hung Worker calls without exporting prompts", async () => {
  bindings.AI.run
    .mockResolvedValueOnce({ response: "" })
    .mockRejectedValueOnce(new Error("secret"))
    .mockReturnValueOnce(new Promise(() => {}));
  await expect(generateText(messages)).rejects.toMatchObject({ code: "invalid_response" });
  await expect(generateText(messages)).rejects.toMatchObject({ code: "unavailable" });
  await expect(generateText(messages, { timeoutMs: 20 })).rejects.toMatchObject({
    code: "timeout",
  });
});
it("sends one message with Cloudflare reply-to, checks the receipt and never retries with Resend", async () => {
  vi.stubEnv("TELEGRAM_BOT_TOKEN", "legacy");
  vi.stubEnv("TELEGRAM_CHAT_ID", "legacy");
  expect(telegramConfig()).toBeNull();
  const mail = {
    from: { name: "DMF", address: "test@example.invalid" },
    to: { name: "", address: "team@example.invalid" },
    replyTo: { name: "", address: "reply@example.invalid" },
    html: "<p>Test</p>",
    subject: "Test",
    messageId: "<abc@example.invalid>",
  };
  expect(isMailConfigured()).toBe(true);
  const transport = getMailTransporter()!;
  bindings.DMF_EMAIL.send
    .mockResolvedValueOnce({ messageId: "cf-1" })
    .mockResolvedValueOnce({})
    .mockRejectedValueOnce(new Error("unavailable"));
  await expect(transport.sendMail(mail)).resolves.toEqual({ accepted: [mail.to] });
  expect(bindings.DMF_EMAIL.send).toHaveBeenCalledWith({
    from: { name: "DMF", email: "test@example.invalid" },
    to: mail.to.address,
    replyTo: mail.replyTo.address,
    subject: "Test",
    html: mail.html,
    headers: { "X-DMF-Delivery": mail.messageId },
  });
  await expect(transport.sendMail(mail)).rejects.toThrow("Missing email receipt");
  await expect(transport.sendMail(mail)).rejects.toThrow("unavailable");
  expect(bindings.DMF_EMAIL.send).toHaveBeenCalledTimes(3);
});
it("uses R2 only for public image uploads, and limits deletes to the exact category and origin", async () => {
  const db = {} as SupabaseClient;
  const file = new File(["fixture"], "outside.html", { type: "image/jpeg" });
  const url = await uploadAdminImage(db, "theme", file);
  expect(url).toMatch(/^https:\/\/media\.dmf-talents\.de\/uploads\/theme\/[\w-]+\.jpg$/);
  expect(bindings.DMF_PUBLIC_MEDIA.put).toHaveBeenCalledOnce();
  await expect(
    uploadAdminImage(db, "theme", new File(["hi"], "bad.html", { type: "text/html" }))
  ).rejects.toThrow();
  for (const input of [
    url.replace("media.", "other."),
    url + "?sig=test",
    url.replace("theme/", "avatars/"),
    url.replace("uploads/theme/", "candidates/dossiers/"),
  ]) {
    expect(await deleteAdminImage(db, "theme", input)).toBe(false);
  }
  expect(bindings.DMF_PUBLIC_MEDIA.delete).not.toHaveBeenCalled();
  expect(await deleteAdminImage(db, "theme", url)).toBe(true);
  expect(bindings.DMF_PUBLIC_MEDIA.delete).toHaveBeenCalledWith(new URL(url).pathname.slice(1));
});
it("searches real local images only", () => {
  const images = searchLibraryImages("Ausbildung");
  expect(images.length).toBeGreaterThan(0);
  for (const item of images) expect(existsSync("public" + item.urls.full)).toBe(true);
});
it("only tags successful opted-in requests with a known form type", () => {
  const writeDataPoint = vi.fn();
  const url = new URL("https://www.dmf-talents.de/api/contact");
  for (const [consent, status, form] of [
    ["1", 200, "appointment"],
    ["0", 200, "appointment"],
    ["1", 503, "appointment"],
    ["1", 200, "secret@example.invalid"],
  ] as const) {
    recordEdgeTelemetry(
      { DMF_TALENTS_ANALYTICS: { writeDataPoint } },
      new Request(url, { method: "POST", headers: { "X-DMF-Analytics": consent } }),
      url,
      "api",
      "BYPASS",
      status,
      1,
      form
    );
  }
  expect(writeDataPoint.mock.calls.map(([p]) => p.blobs[6])).toEqual(["appointment", "", "", ""]);
});
