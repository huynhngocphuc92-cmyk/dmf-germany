import { getPublishedSitemapPosts } from "@/app/admin/posts/actions";
import { isNoindexBlogSlug } from "@/lib/blog/seo-taxonomy";
import { PUBLIC_ROUTES, SITE_URL, siteUrl } from "../site";

export const INDEXNOW_KEY = "d4f81a18ab16a296a59b3c0de2026da1";
export const INDEXNOW_HOST = new URL(SITE_URL).host;
export const INDEXNOW_KEY_LOCATION = siteUrl(`/${INDEXNOW_KEY}.txt`);

export const INDEXNOW_ENDPOINTS = ["https://api.indexnow.org/indexnow"] as const;

export const AI_DISCOVERY_PATHS = [
  "/llms.txt",
  "/llms-full.txt",
  "/openapi.json",
  "/.well-known/agent.json",
  "/.well-known/ai-plugin.json",
  "/index.md",
  "/services/skilled-workers.md",
  "/services/azubi.md",
  "/services/seasonal.md",
  "/roi-rechner.md",
  "/fuer-arbeitgeber/zeitplan.md",
] as const;

// Reuse the same published posts and exclusion rules as the public sitemap.
export async function buildIndexNowUrlList(): Promise<string[]> {
  const { data, error } = await getPublishedSitemapPosts();
  if (error || !data) throw new Error("Published pages unavailable");
  const urls = new Set<string>();
  for (const route of [...PUBLIC_ROUTES, ...AI_DISCOVERY_PATHS]) urls.add(siteUrl(route));
  for (const { slug } of data) {
    if (!slug || slug === "fixture-current" || isNoindexBlogSlug(slug)) continue;
    urls.add(siteUrl(`/blog/${encodeURIComponent(slug)}`));
  }
  return [...urls];
}

export interface IndexNowEndpointResult {
  endpoint: string;
  status: number;
  ok: boolean;
  statusText: string;
}

export interface IndexNowSubmissionSummary {
  ok: boolean;
  host: string;
  key: string;
  keyLocation: string;
  urlCount: number;
  submittedAt: string;
  results: IndexNowEndpointResult[];
}

/**
 * Submit once to the shared IndexNow endpoint from the Worker.
 * HTTP 200 (OK) and HTTP 202 (Accepted - key verification pending) both indicate success.
 */
export async function submitIndexNowBatch(
  customUrls?: string[],
  fetchImpl: typeof fetch = fetch
): Promise<IndexNowSubmissionSummary> {
  const available = new Set(await buildIndexNowUrlList());
  const urlList = customUrls === undefined ? [...available] : [...new Set(customUrls)];
  if (!urlList.length || urlList.some((url) => !available.has(url))) {
    throw new RangeError("Use only canonical public URLs from this site");
  }

  const payload = {
    host: INDEXNOW_HOST,
    key: INDEXNOW_KEY,
    keyLocation: INDEXNOW_KEY_LOCATION,
    urlList,
  };

  const results: IndexNowEndpointResult[] = [];

  for (const endpoint of INDEXNOW_ENDPOINTS) {
    try {
      const response = await fetchImpl(endpoint, {
        method: "POST",
        redirect: "error",
        signal: AbortSignal.timeout(10_000),
        headers: {
          "Content-Type": "application/json; charset=utf-8",
        },
        body: JSON.stringify(payload),
      });
      const accepted = response.status === 200 || response.status === 202;
      results.push({
        endpoint,
        status: response.status,
        ok: accepted,
        statusText: response.statusText || (accepted ? "Accepted" : "Failed"),
      });
    } catch {
      results.push({
        endpoint,
        status: 0,
        ok: false,
        statusText: "Network error",
      });
    }
  }

  return {
    ok: results.some((r) => r.ok),
    host: INDEXNOW_HOST,
    key: INDEXNOW_KEY,
    keyLocation: INDEXNOW_KEY_LOCATION,
    urlCount: urlList.length,
    submittedAt: new Date().toISOString(),
    results,
  };
}
