import { workerBindings } from "@/lib/cloudflare/services";
import { PUBLIC_MEDIA_BASE_URL } from "./r2-public";

// Public admin images only. Never store student documents or signed URLs here.
type Category = "theme" | "covers" | "avatars";
const extensions = new Map([
  ["image/jpeg", "jpg"],
  ["image/png", "png"],
  ["image/webp", "webp"],
  ["image/gif", "gif"],
  ["image/avif", "avif"],
]);

function mediaBucket() {
  const bucket = workerBindings()?.DMF_PUBLIC_MEDIA;
  if (!bucket) throw new Error("Public media binding unavailable");
  return bucket;
}

export async function uploadAdminImage(category: Category, file: File) {
  const ext = extensions.get(file.type);
  if (!ext || !file.size || file.size > 5 * 1024 * 1024) throw new Error("Invalid public image");
  const name = `${crypto.randomUUID()}.${ext}`;
  const key = `uploads/${category}/${name}`;
  await mediaBucket().put(key, await file.arrayBuffer(), {
    httpMetadata: { contentType: file.type, cacheControl: "public, max-age=3600" },
  });
  return `${PUBLIC_MEDIA_BASE_URL}/${key}`;
}

// Determine ownership from the stored URL.
// An arbitrary URL or another category must never delete a similarly named object.
export async function deleteAdminImage(category: Category, value: string) {
  let url: URL;
  try {
    url = new URL(value, "https://local.invalid");
  } catch {
    return false;
  }
  if (url.search || url.hash || url.username || url.password) return false;
  if (url.origin !== new URL(PUBLIC_MEDIA_BASE_URL).origin) return false;
  const key = url.pathname.slice(1);
  if (key.startsWith(`uploads/${category}/`)) {
    if (!/^uploads\/[a-z]+\/[a-f0-9-]{36}\.(jpg|png|webp|gif|avif)$/.test(key)) return false;
    await mediaBucket().delete(key);
    return true;
  }
  const legacyBucket = category === "avatars" ? "candidates" : "images";
  const legacyPrefix = `legacy/${legacyBucket}/`;
  if (key.startsWith(legacyPrefix)) {
    const rest = key.slice(legacyPrefix.length);
    if (
      rest.includes("..") ||
      !/^(theme\/)?[a-zA-Z0-9._-]+$/.test(rest) ||
      (category === "theme" && !rest.startsWith("theme/"))
    ) {
      return false;
    }
    await mediaBucket().delete(key);
    return true;
  }
  return false;
}
