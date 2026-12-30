import { afterEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import path from "node:path";

vi.mock("server-only", () => ({}));
const admin = vi.hoisted(() => vi.fn());
vi.mock("@/lib/auth/admin", () => ({ requireAdmin: admin }));
vi.mock("@/app/admin/posts/actions", () => ({
  getPublishedSitemapPosts: async () => ({
    data: [
      ...Array.from({ length: 145 }, (_, i) => ({ slug: "post-" + i })),
      { slug: "post-1" },
      { slug: "fixture-current" },
      { slug: "wohnung-anmeldung-bmg-rundfunkbeitrag-gez-unterkunft-arbeitgeber" },
    ],
    error: null,
  }),
}));
import { notifySearchEngines } from "@/app/admin/settings/actions";
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});

import {
  buildIndexNowUrlList,
  INDEXNOW_KEY,
  INDEXNOW_KEY_LOCATION,
  submitIndexNowBatch,
} from "@/lib/seo/indexnow";
import { GET, POST } from "@/app/api/ops/indexnow/route";

describe("IndexNow Instant AI Indexing System", () => {
  it("verifies the static IndexNow key file exists in public/ with matching content", () => {
    const keyFilePath = path.join(process.cwd(), "public", `${INDEXNOW_KEY}.txt`);
    expect(fs.existsSync(keyFilePath)).toBe(true);
    const content = fs.readFileSync(keyFilePath, "utf8").trim();
    expect(content).toBe(INDEXNOW_KEY);
    expect(INDEXNOW_KEY_LOCATION).toBe(`https://www.dmf-talents.de/${INDEXNOW_KEY}.txt`);
  });

  it("builds a complete deduplicated URL list of 180+ canonical pages, AI manifests, and blog posts", async () => {
    const urls = await buildIndexNowUrlList();
    expect(urls).toContain("https://www.dmf-talents.de/blog/post-144");
    expect(urls.join(" ")).not.toMatch(/wohnung-anmeldung|fixture-current/);
    expect(urls.length).toBeGreaterThanOrEqual(185);
    expect(new Set(urls).size).toBe(urls.length);
    expect(urls).toContain("https://www.dmf-talents.de/");
    expect(urls).toContain("https://www.dmf-talents.de/services/skilled-workers");
    expect(urls).toContain("https://www.dmf-talents.de/services/azubi");
    expect(urls).toContain("https://www.dmf-talents.de/roi-rechner");
    expect(urls).toContain("https://www.dmf-talents.de/llms.txt");
    expect(urls).toContain("https://www.dmf-talents.de/.well-known/agent.json");
  });

  it("submits URLs once to the shared IndexNow endpoint", async () => {
    const mockFetch = vi.fn().mockResolvedValue({
      status: 200,
      statusText: "OK",
    }) as unknown as typeof fetch;

    const summary = await submitIndexNowBatch(
      ["https://www.dmf-talents.de/", "https://www.dmf-talents.de/services/skilled-workers"],
      mockFetch
    );

    expect(summary.ok).toBe(true);
    expect(summary.urlCount).toBe(2);
    expect(summary.results).toHaveLength(1);
    expect(mockFetch).toHaveBeenCalledExactlyOnceWith(
      "https://api.indexnow.org/indexnow",
      expect.objectContaining({ redirect: "error", method: "POST" })
    );
    expect(summary.results.every((r) => r.ok && r.status === 200)).toBe(true);
  });

  it("enforces Bearer token authorization on GET and POST /api/ops/indexnow", async () => {
    vi.stubEnv("DMF_OPS_TOKEN", "test-ops-secret-token");

    const unauthReq = new Request("http://localhost:3000/api/ops/indexnow");
    const unauthRes = await GET(unauthReq);
    expect(unauthRes.status).toBe(401);

    const authReq = new Request("http://localhost:3000/api/ops/indexnow", {
      headers: { Authorization: "Bearer test-ops-secret-token" },
    });
    const authRes = await GET(authReq);
    expect(authRes.status).toBe(200);
    const body = await authRes.json();
    expect(body.status).toBe("ready");
    expect(body.urlCount).toBeGreaterThanOrEqual(185);

    const postUnauth = await POST(
      new Request("http://localhost:3000/api/ops/indexnow", { method: "POST" })
    );
    expect(postUnauth.status).toBe(401);
  });

  it.each([
    [],
    ["https://www.dmf-talents.de.evil.invalid/"],
    ["https://www.dmf-talents.de/admin"],
    ["https://www.dmf-talents.de/?email=test"],
  ])("rejects private or noncanonical URLs without network access, case %#", async (...values) => {
    const mockFetch = vi.fn();
    await expect(submitIndexNowBatch(values as string[], mockFetch)).rejects.toThrow("canonical");
    expect(mockFetch).not.toHaveBeenCalled();
  });
  it("requires admin access, avoids preview writes and only contacts IndexNow on an authorized request", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ status: 202, statusText: "Accepted" }));
    admin.mockRejectedValueOnce(new Error("denied"));
    await expect(notifySearchEngines()).rejects.toThrow("denied");
    vi.stubEnv("APP_ENV", "preview");
    expect(await notifySearchEngines()).toContain("chính thức");
    expect(fetch).not.toHaveBeenCalled();
    vi.stubEnv("APP_ENV", "production");
    expect(await notifySearchEngines()).toContain("IndexNow đã nhận");
    expect(fetch).toHaveBeenCalledOnce();
  });
});
