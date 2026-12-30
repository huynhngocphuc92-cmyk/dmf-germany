import type { SupabaseClient } from "@supabase/supabase-js";
import { r2UploadsEnabled, workerBindings } from "@/lib/cloudflare/services";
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

export async function uploadAdminImage(db: SupabaseClient, category: Category, file: File) {
  const ext = extensions.get(file.type);
  if (!ext || !file.size || file.size > 5 * 1024 * 1024) throw new Error("Invalid public image");
  const name = `${crypto.randomUUID()}.${ext}`;
  if (r2UploadsEnabled()) {
    const key = `uploads/${category}/${name}`;
    await mediaBucket().put(key, await file.arrayBuffer(), {
      httpMetadata: { contentType: file.type, cacheControl: "public, max-age=3600" },
    });
    return `${PUBLIC_MEDIA_BASE_URL}/${key}`;
  }
  const store = db.storage.from(category === "avatars" ? "candidates" : "images");
  const path = category === "theme" ? `theme/${name}` : name;
  const { error } = await store.upload(path, file, { cacheControl: "3600", upsert: false });
  if (error) throw error;
  return store.getPublicUrl(path).data.publicUrl;
}

// Determine ownership from the stored URL, including after a provider rollback.
// An arbitrary URL or another category must never delete a similarly named object.
export async function deleteAdminImage(db: SupabaseClient, category: Category, value: string) {
  const url = new URL(value, "https://local.invalid");
  if (url.search || url.hash || url.username || url.password) return false;
  const key = url.pathname.slice(1);
  if (
    url.origin === new URL(PUBLIC_MEDIA_BASE_URL).origin &&
    key.startsWith(`uploads/${category}/`)
  ) {
    if (!/^uploads\/[a-z]+\/[a-f0-9-]{36}\.(jpg|png|webp|gif|avif)$/.test(key)) return false;
    await mediaBucket().delete(key);
    return true;
  }
  const project = process.env.NEXT_PUBLIC_SUPABASE_URL;
  if (!project || url.origin !== new URL(project).origin) return false;
  const bucket = category === "avatars" ? "candidates" : "images";
  const prefix = `storage/v1/object/public/${bucket}/`;
  if (!key.startsWith(prefix)) return false;
  const path = key.slice(prefix.length);
  if (
    !/^(theme\/)?[a-zA-Z0-9_-]+\.[a-zA-Z0-9]+$/.test(path) ||
    path.startsWith("theme/") !== (category === "theme")
  )
    return false;
  const { error } = await db.storage.from(bucket).remove([path]);
  if (error) throw error;
  return true;
}
