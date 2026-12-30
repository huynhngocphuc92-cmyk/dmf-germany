"use server";

import { getCloudflareContext } from "@opennextjs/cloudflare";
import { revalidatePath } from "next/cache";
import { cache } from "react";
import { requireAdmin } from "@/lib/auth/admin";
import { invalidateEdgeCachePaths } from "@/lib/cloudflare/edge-worker";
import { PRIMARY_CONTACT } from "@/lib/company/contact";
import { getD1, nowIso, requireD1 } from "@/lib/db/d1";
import { deleteAdminImage, uploadAdminImage } from "@/lib/media/admin-images";
import type { SiteConfigItem, SiteConfigGrouped } from "@/types/theme";

type CachedAssetRow = Pick<SiteConfigItem, "key" | "value" | "asset_type">;

const SITE_ASSETS_CACHE_ORIGIN = "https://www.dmf-talents.de";
const SITE_ASSETS_CACHE_TTL_SECONDS = 300;
const seenSerializedKeySets = new Set<string>([
  JSON.stringify(["contact_email", "header_hotline", "header_logo", "logo_url", "site_logo"]),
  JSON.stringify(["header_logo", "logo_url", "site_logo"]),
  JSON.stringify([
    "home_cta_bg",
    "home_hero_bg",
    "home_hero_overlay_opacity",
    "home_intro_img",
    "home_intro_video_thumb",
    "home_partner_banner",
    "home_prog_hotel_img",
    "home_prog_nursing_img",
    "home_prog_tech_img",
    "home_rep_de_img",
    "home_rep_vn_img",
  ]),
]);

function getWorkerEdgeCacheContext(): {
  cache: Cache;
  waitUntil: (promise: Promise<unknown>) => void;
} | null {
  try {
    const { ctx } = getCloudflareContext();
    const cacheStorage = globalThis.caches as unknown as { default?: Cache } | undefined;
    const defaultCache = cacheStorage?.default;
    if (!defaultCache || typeof defaultCache.match !== "function") return null;
    return {
      cache: defaultCache,
      waitUntil: (promise) => {
        if (typeof ctx?.waitUntil === "function") {
          ctx.waitUntil(promise);
        } else {
          void promise;
        }
      },
    };
  } catch {
    return null;
  }
}

function siteAssetsCacheRequest(serializedKeys: string): Request {
  return new Request(
    `${SITE_ASSETS_CACHE_ORIGIN}/__internal_cache/v2/site-assets?keys=${encodeURIComponent(serializedKeys)}`,
    { method: "GET" }
  );
}

async function invalidateSiteAssetCaches(): Promise<void> {
  const edge = getWorkerEdgeCacheContext();
  if (edge) {
    await Promise.all(
      [...seenSerializedKeySets].map((serialized) =>
        edge.cache.delete(siteAssetsCacheRequest(serialized)).catch(() => false)
      )
    );
  }
  await invalidateEdgeCachePaths(["/", "/fuer-arbeitgeber/branchen"]);
}

const DEFAULT_REPRESENTATIVE_ASSETS: SiteConfigItem[] = [
  {
    key: "home_rep_de_img",
    asset_type: "image",
    value: "/images/home/umit-elezov.jpg",
    image_url: "/images/home/umit-elezov.jpg",
    label: "Ảnh Đại Diện tại Đức (Umit Elezov)",
    description: "Hình chân dung đại diện pháp nhân tại Đức ở mục Giới thiệu",
    section: "home",
  },
  {
    key: "home_rep_vn_img",
    asset_type: "image",
    value: "/images/home/achim-betticher.jpg",
    image_url: "/images/home/achim-betticher.jpg",
    label: "Ảnh Đại Diện tại Việt Nam (Achim Betticher)",
    description: "Hình chân dung đại diện pháp nhân tại Việt Nam ở mục Giới thiệu",
    section: "home",
  },
];

function normalizeSiteAssetValue(key: string, value: string | null | undefined): string | null {
  if (!value) return null;
  if (key === "contact_email" && value.trim().toLowerCase().endsWith("@dmf.edu.vn")) {
    return PRIMARY_CONTACT.email;
  }
  return value;
}

async function fetchSiteConfigs(): Promise<SiteConfigItem[]> {
  const db = getD1();
  if (!db) return [];

  const { results } = await db
    .prepare("SELECT * FROM site_assets ORDER BY section ASC, label ASC")
    .all<Record<string, unknown>>();

  return (results ?? []).map((item: Record<string, unknown>) => {
    const normalizedValue = normalizeSiteAssetValue(
      String(item.key || ""),
      (item.value as string | null) ?? null
    );
    return {
      ...item,
      section: (item.section as string) || "settings",
      asset_type: (item.asset_type as string) || (normalizedValue ? "image" : "text"),
      value: normalizedValue,
      image_url: normalizedValue,
    };
  }) as SiteConfigItem[];
}

export async function getSiteConfigs(): Promise<{
  data: SiteConfigGrouped | null;
  error: string | null;
}> {
  try {
    await requireAdmin();
    const configs = await fetchSiteConfigs();
    if (configs.length === 0) {
      return { data: {}, error: null };
    }

    const normalizedConfigs = configs.map((item) => ({
      ...item,
      value: item.value ?? null,
      image_url: item.value ?? null,
    }));

    const existingKeys = new Set(normalizedConfigs.map((item) => item.key));
    for (const defaultAsset of DEFAULT_REPRESENTATIVE_ASSETS) {
      if (!existingKeys.has(defaultAsset.key)) {
        normalizedConfigs.push({
          ...defaultAsset,
          value: defaultAsset.value ?? null,
          image_url: defaultAsset.value ?? null,
        });
      }
    }

    const grouped = normalizedConfigs.reduce<SiteConfigGrouped>((acc, item) => {
      const section = item.section || "settings";
      if (!acc[section]) acc[section] = [];
      acc[section].push(item);
      return acc;
    }, {});

    return { data: grouped, error: null };
  } catch (err) {
    console.error("Error in getSiteConfigs:", err);
    return {
      data: null,
      error: err instanceof Error ? err.message : "Failed to fetch site assets",
    };
  }
}

export const getSiteAssets = getSiteConfigs;

export async function getThemeConfig(): Promise<{
  data: Record<string, string | null> | null;
  error: string | null;
}> {
  try {
    const configs = await fetchSiteConfigs();
    const themeConfig = configs.reduce<Record<string, string | null>>((acc, item) => {
      acc[item.key] = item.value ?? null;
      return acc;
    }, {});
    return { data: themeConfig, error: null };
  } catch (err) {
    console.error("Error in getThemeConfig:", err);
    return { data: null, error: "Failed to fetch theme config" };
  }
}

export async function getSiteConfigByKey(key: string): Promise<{
  data: SiteConfigItem | null;
  error: string | null;
}> {
  try {
    const db = getD1();
    if (!db) return { data: null, error: null };
    const row = await db
      .prepare("SELECT * FROM site_assets WHERE key = ? LIMIT 1")
      .bind(key)
      .first<SiteConfigItem>();
    if (!row) return { data: null, error: null };
    return {
      data: { ...row, value: normalizeSiteAssetValue(row.key, row.value) },
      error: null,
    };
  } catch (err) {
    console.error("Error in getSiteConfigByKey:", err);
    return { data: null, error: "Failed to fetch site config" };
  }
}

const fetchSiteConfigsByKeys = cache(
  async (
    serializedKeys: string
  ): Promise<{
    data: CachedAssetRow[] | null;
    error: string | null;
  }> => {
    const edge = getWorkerEdgeCacheContext();
    const cacheReq = edge ? siteAssetsCacheRequest(serializedKeys) : null;
    if (edge && cacheReq) {
      seenSerializedKeySets.add(serializedKeys);
      try {
        const hit = await edge.cache.match(cacheReq);
        if (hit) {
          const parsed = (await hit.json()) as CachedAssetRow[];
          return { data: parsed, error: null };
        }
      } catch {
        // Ignore edge cache error and fall through to D1.
      }
    }

    try {
      const db = getD1();
      if (!db) return { data: [], error: null };
      const keys = JSON.parse(serializedKeys) as string[];
      if (keys.length === 0) return { data: [], error: null };
      const placeholders = keys.map(() => "?").join(", ");
      const { results } = await db
        .prepare(`SELECT key, value, asset_type FROM site_assets WHERE key IN (${placeholders})`)
        .bind(...keys)
        .all<CachedAssetRow>();

      const normalized: CachedAssetRow[] = (results ?? []).map((item: CachedAssetRow) => ({
        ...item,
        value: normalizeSiteAssetValue(item.key, item.value),
      }));

      if (edge && cacheReq && results) {
        edge.waitUntil(
          edge.cache
            .put(
              cacheReq,
              new Response(JSON.stringify(normalized), {
                status: 200,
                headers: {
                  "Content-Type": "application/json",
                  "Cache-Control": `public, max-age=${SITE_ASSETS_CACHE_TTL_SECONDS}`,
                },
              })
            )
            .catch(() => {})
        );
      }

      return { data: normalized, error: null };
    } catch (error) {
      console.error("Error fetching site assets by keys:", error);
      return { data: null, error: "Failed to fetch site assets" };
    }
  }
);

export async function getSiteConfigsByKeys(keys: string[]) {
  if (keys.length === 0) return { data: [], error: null };
  return fetchSiteConfigsByKeys(JSON.stringify([...new Set(keys)].sort()));
}

export async function updateSiteConfig(
  key: string,
  newValue: string | null,
  _assetType?: "image" | "color" | "text" | "boolean"
): Promise<{ error: string | null }> {
  try {
    await requireAdmin();
    const db = requireD1();
    const defaultRepAsset = DEFAULT_REPRESENTATIVE_ASSETS.find((item) => item.key === key);
    const ts = nowIso();

    if (defaultRepAsset) {
      await db
        .prepare(
          `INSERT INTO site_assets (key, value, asset_type, label, description, section, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`
        )
        .bind(
          defaultRepAsset.key,
          newValue,
          defaultRepAsset.asset_type,
          defaultRepAsset.label,
          defaultRepAsset.description,
          defaultRepAsset.section,
          ts
        )
        .run();
    } else {
      await db
        .prepare("UPDATE site_assets SET value = ?, updated_at = ? WHERE key = ?")
        .bind(newValue, ts, key)
        .run();
    }

    revalidatePath("/", "layout");
    revalidatePath("/", "page");
    revalidatePath("/admin/theme", "page");
    revalidatePath("/admin/theme", "layout");
    revalidatePath("/blog", "layout");
    revalidatePath("/services", "layout");
    await invalidateSiteAssetCaches();

    return { error: null };
  } catch (err) {
    console.error("Error in updateSiteConfig:", err);
    return { error: "Failed to update site config" };
  }
}

export async function uploadThemeImage(
  formData: FormData
): Promise<{ url: string | null; error: string | null }> {
  try {
    await requireAdmin();

    const file = formData.get("file") as File;
    if (!file) return { url: null, error: "No file provided" };
    if (file.size > 5 * 1024 * 1024) {
      return { url: null, error: "File too large. Maximum 5MB allowed." };
    }
    const allowedTypes = ["image/jpeg", "image/png", "image/webp", "image/gif"];
    if (!allowedTypes.includes(file.type)) {
      return { url: null, error: "Invalid file type. Only JPG, PNG, WebP, GIF allowed." };
    }

    const url = await uploadAdminImage("theme", file);
    return { error: null, url };
  } catch (err) {
    console.error("Error in uploadThemeImage:", err);
    return { url: null, error: "Failed to upload image" };
  }
}

export async function deleteThemeImage(url: string): Promise<{ error: string | null }> {
  try {
    await requireAdmin();
    const removed = await deleteAdminImage("theme", url);
    return { error: removed ? null : "Invalid image URL" };
  } catch (err) {
    console.error("Error in deleteThemeImage:", err);
    return { error: "Failed to delete image" };
  }
}

export async function createSiteConfig(
  config: Omit<SiteConfigItem, "created_at" | "updated_at">
): Promise<{ error: string | null }> {
  try {
    await requireAdmin();
    const db = requireD1();
    await db
      .prepare(
        `INSERT INTO site_assets (key, value, label, description, asset_type, section, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      )
      .bind(
        config.key,
        config.value ?? "",
        config.label ?? null,
        config.description ?? null,
        config.asset_type ?? "image",
        config.section ?? "general",
        nowIso()
      )
      .run();

    revalidatePath("/admin/theme");
    await invalidateSiteAssetCaches();
    return { error: null };
  } catch (err) {
    console.error("Error in createSiteConfig:", err);
    return { error: "Failed to create site config" };
  }
}
