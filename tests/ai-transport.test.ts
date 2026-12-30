import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { analyzeChatSessionWithAI } from "@/app/admin/chats/actions";
import { generateText, WORKERS_AI_MODEL } from "@/lib/ai/text";

const mocks = vi.hoisted(() => ({ run: vi.fn(), requireAdmin: vi.fn(), session: vi.fn() }));
vi.mock("server-only", () => ({}));
vi.mock("@opennextjs/cloudflare", () => ({
  getCloudflareContext: () => ({ env: { AI: { run: mocks.run } } }),
}));
vi.mock("@/lib/auth/admin", () => ({ requireAdmin: mocks.requireAdmin }));
vi.mock("@/lib/db/requests", () => ({ getChatSessionBySessionId: mocks.session }));

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubEnv("APP_ENV", "production");
  vi.stubEnv("OPENROUTER_API_KEY", "unused");
  vi.stubEnv("XAI_API_KEY", "unused");
  vi.stubEnv("GEMINI_API_KEY", "unused");
  vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("external request forbidden")));
  mocks.session.mockResolvedValue({
    messages: [{ role: "user", content: "Wir möchten Personal einstellen." }],
    lead_email: "example@example.invalid",
    lead_phone: "0123456789",
    lead_company: "Test GmbH",
  });
});
afterEach(() => {
  expect(fetch).not.toHaveBeenCalled();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("private conversation analysis", () => {
  it("requires admin access before reading a conversation or invoking AI", async () => {
    mocks.requireAdmin.mockRejectedValue(new Error("denied"));
    expect(await analyzeChatSessionWithAI("test")).toBeNull();
    expect(mocks.session).not.toHaveBeenCalled();
    expect(mocks.run).not.toHaveBeenCalled();
  });

  it("uses Workers AI without attaching contact fields to the conversation", async () => {
    mocks.run.mockResolvedValue({
      response: JSON.stringify({ summary: "Personalbedarf", segment: "b2b_employer" }),
    });
    expect(await analyzeChatSessionWithAI("test")).toMatchObject({
      summary: "Personalbedarf",
      segment: "b2b_employer",
    });
    expect(mocks.run).toHaveBeenCalledOnce();
    const [model, input] = mocks.run.mock.calls[0];
    expect(model).toBe(WORKERS_AI_MODEL);
    expect(input.messages[1].content).toContain("Personal einstellen");
    expect(JSON.stringify(input)).not.toMatch(/example@|0123456789|Test GmbH/);
  });

  it.each(["backend failure", "malformed response"])(
    "uses the local draft on %s",
    async (failure) => {
      if (failure === "backend failure")
        mocks.run.mockRejectedValue(new Error("private provider response"));
      else mocks.run.mockResolvedValue({ response: "{} malformed" });
      const result = await analyzeChatSessionWithAI("test");
      expect(result?.segment).toBe("b2b_employer");
      expect(result?.followUpEmailDraft).toContain("DMF Talents");
      expect(JSON.stringify(result)).not.toContain("private provider response");
      expect(mocks.run).toHaveBeenCalledOnce();
    }
  );

  it("does not start AI requests on empty transcripts", async () => {
    mocks.session.mockResolvedValue({ messages: [] });
    await analyzeChatSessionWithAI("test");
    expect(mocks.run).not.toHaveBeenCalled();
  });
  it("cannot reactivate external services through stale environment values", async () => {
    vi.stubEnv("APP_ENV", "preview");
    vi.stubEnv("DMF_AI_PROVIDER", "legacy");
    await expect(generateText([{ role: "user", content: "test" }])).rejects.toMatchObject({
      code: "model_unavailable",
    });
    expect(mocks.run).not.toHaveBeenCalled();
  });
  it("cancels a running request without forwarding it elsewhere", async () => {
    const controller = new AbortController();
    mocks.run.mockReturnValue(new Promise(() => {}));
    const answer = generateText([{ role: "user", content: "test" }], { signal: controller.signal });
    controller.abort();
    await expect(answer).rejects.toMatchObject({ code: "timeout" });
    expect(mocks.run.mock.calls[0][2].signal.aborted).toBe(true);
  });
});

it("keeps map layers and fonts on the local deployment", () => {
  const regions = JSON.parse(readFileSync("components/map/germany.json", "utf8"));
  expect(
    new Set(regions.features.map((f: { properties: { name: string } }) => f.properties.name)).size
  ).toBe(16);
  expect(readFileSync("components/map/SuccessMap.tsx", "utf8")).not.toMatch(
    /TileLayer|tile\.openstreetmap/
  );
  expect(readFileSync("app/layout.tsx", "utf8")).not.toContain("next/font/google");
  expect(readFileSync("next.config.ts", "utf8")).not.toMatch(
    /tile\.openstreetmap|picsum\.photos|images\.unsplash/
  );
});
