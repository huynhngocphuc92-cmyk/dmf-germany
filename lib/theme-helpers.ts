import { getSiteConfigByKey, getSiteConfigsByKeys } from "@/actions/theme-actions";

/**
 * Validate whether a string is a valid public image URL/path:
 * - Relative paths: "/uploads/image.jpg"
 * - Absolute URLs: "http://..." or "https://..." (including Cloudflare R2 media.dmf-talents.de)
 */
function isValidImagePath(value: string | null | undefined): boolean {
  if (!value || typeof value !== "string") return false;
  if (value.startsWith("/")) return true;
  if (value.startsWith("http://") || value.startsWith("https://")) return true;
  return false;
}

export async function loadAssets(keys: string[]): Promise<Record<string, string | null>> {
  const assets: Record<string, string | null> = {};
  const { data, error } = await getSiteConfigsByKeys(keys);
  const byKey = new Map((error ? [] : (data ?? [])).map((asset) => [asset.key, asset]));

  for (const key of keys) {
    const asset = byKey.get(key);
    const value = asset?.value || null;
    if (value === key) {
      assets[key] = null;
      continue;
    }
    const isImageKey = key.toLowerCase().endsWith("_img") || key.toLowerCase().includes("image");
    if (
      (isImageKey || asset?.asset_type?.toUpperCase() === "IMAGE") &&
      value &&
      !isValidImagePath(value)
    ) {
      assets[key] = null;
      continue;
    }
    assets[key] = value;
  }

  return assets;
}

export async function getAssetValue(key: string): Promise<string | null> {
  const { data: asset } = await getSiteConfigByKey(key);
  const value = asset?.value || null;
  if (value === key) return null;
  const isImageKey = key.toLowerCase().endsWith("_img") || key.toLowerCase().includes("image");
  if (
    (isImageKey || asset?.asset_type?.toUpperCase() === "IMAGE") &&
    value &&
    !isValidImagePath(value)
  ) {
    return null;
  }
  return value;
}
