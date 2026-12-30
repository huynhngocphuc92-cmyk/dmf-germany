import { workerBindings } from "@/lib/cloudflare/services";
import { hmacSha256Hex, timingSafeEqualHex } from "@/lib/db/d1";
import { getDeployEnv } from "@/lib/env/runtime";
import type { StudentDocument, StudentProfile } from "./types";

export const STUDENT_DOCS_BUCKET = "student-documents";
export const STORAGE_URI_PREFIX = `storage://${STUDENT_DOCS_BUCKET}/`;
export const SIGNED_READ_TTL_SECONDS = 60 * 60; // 1 hour
export const SIGNED_UPLOAD_TTL_SECONDS = 15 * 60; // 15 minutes
export const PORTAL_STORAGE_ENDPOINT = "/api/portal/storage";

export interface R2HttpMetadataLike {
  contentType?: string;
  cacheControl?: string;
}

export interface R2RangeLike {
  offset?: number;
  length?: number;
}

export interface R2ObjectLike {
  key: string;
  size: number;
  httpMetadata?: R2HttpMetadataLike;
}

export interface R2ObjectBodyLike extends R2ObjectLike {
  range?: R2RangeLike;
  body: ReadableStream<Uint8Array>;
  arrayBuffer(): Promise<ArrayBuffer>;
}

export interface R2BucketLike {
  put(
    key: string,
    body: ArrayBuffer | Uint8Array | ReadableStream,
    options?: { httpMetadata?: R2HttpMetadataLike }
  ): Promise<R2ObjectLike | null>;
  head(key: string): Promise<R2ObjectLike | null>;
  get(key: string, options?: { range?: R2RangeLike }): Promise<R2ObjectBodyLike | null>;
  delete(key: string | string[]): Promise<void>;
}

let testR2Override: R2BucketLike | null = null;

/** Test-only injection hook for private R2 bucket. */
export function setTestPrivateR2(bucket: R2BucketLike | null) {
  testR2Override = bucket;
}

export function getPrivateMediaBucket(): R2BucketLike | null {
  if (testR2Override) return testR2Override;
  return (workerBindings()?.DMF_PRIVATE_MEDIA as unknown as R2BucketLike | undefined) ?? null;
}

function getSigningSecret(): string {
  const secret = (process.env.DMF_AUTH_SECRET || process.env.DMF_OPS_TOKEN || "").trim();
  if (secret) return secret;
  if (!getDeployEnv()) {
    return "dmf-local-dev-storage-signing-key";
  }
  throw new Error("Missing DMF_AUTH_SECRET or DMF_OPS_TOKEN for private storage URL signing");
}

export function isValidPortalStoragePath(storagePath: string): boolean {
  if (!storagePath || storagePath.length > 400) return false;
  if (storagePath.includes("..") || storagePath.includes("\\") || storagePath.startsWith("/")) {
    return false;
  }
  return /^portal\/[a-zA-Z0-9_-]+\/[a-zA-Z0-9._-]+$/.test(storagePath);
}

export function sanitizeStorageFileName(fileName: string, fallbackExt: string): string {
  const base = fileName
    .trim()
    .replace(/[^a-zA-Z0-9._-]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 80);
  if (!base) return `file.${fallbackExt}`;
  return base.includes(".") ? base : `${base}.${fallbackExt}`;
}

/**
 * Convert an expiring portal storage URL back into a canonical
 * `storage://student-documents/portal/<uid>/...` reference before persisting to D1,
 * while keeping external links (e.g. YouTube) intact.
 */
export function normalizeStoredVideoReference(
  rawUrl: string | null | undefined,
  allowedUserId?: string
): string | null {
  const trimmed = (rawUrl || "").trim();
  if (!trimmed) return null;

  if (trimmed.startsWith(STORAGE_URI_PREFIX)) {
    const storagePath = trimmed.slice(STORAGE_URI_PREFIX.length);
    if (!isValidPortalStoragePath(storagePath)) return null;
    if (allowedUserId && !storagePath.startsWith(`portal/${allowedUserId}/`)) {
      return null;
    }
    return trimmed;
  }

  // Handle relative or absolute signed portal URLs: /api/portal/storage?path=...
  try {
    const parsed = new URL(trimmed, "https://local.invalid");
    if (parsed.pathname === PORTAL_STORAGE_ENDPOINT) {
      const cleanPath = parsed.searchParams.get("path") || "";
      if (!isValidPortalStoragePath(cleanPath)) return null;
      if (allowedUserId && !cleanPath.startsWith(`portal/${allowedUserId}/`)) {
        return null;
      }
      return `${STORAGE_URI_PREFIX}${cleanPath}`;
    }
  } catch {
    // Keep external URL check below
  }

  return trimmed;
}

export async function createSignedUploadUrl(params: {
  userId: string;
  storagePath: string;
  mimeType: string;
  maxBytes: number;
}): Promise<string> {
  const exp = Math.floor(Date.now() / 1000) + SIGNED_UPLOAD_TTL_SECONDS;
  const payload = `upload\n${params.userId}\n${params.storagePath}\n${params.mimeType}\n${params.maxBytes}\n${exp}`;
  const sig = await hmacSha256Hex(getSigningSecret(), payload);
  const query = new URLSearchParams({
    path: params.storagePath,
    mime: params.mimeType,
    max: String(params.maxBytes),
    exp: String(exp),
    sig,
  });
  return `${PORTAL_STORAGE_ENDPOINT}?${query.toString()}`;
}

export async function verifySignedUploadUrl(params: {
  userId: string;
  storagePath: string;
  mimeType: string;
  maxBytes: number;
  exp: number;
  sig: string;
}): Promise<boolean> {
  if (!Number.isFinite(params.exp) || params.exp < Math.floor(Date.now() / 1000)) return false;
  if (!/^[a-f0-9]{64}$/.test(params.sig)) return false;
  try {
    const payload = `upload\n${params.userId}\n${params.storagePath}\n${params.mimeType}\n${params.maxBytes}\n${params.exp}`;
    const expected = await hmacSha256Hex(getSigningSecret(), payload);
    return timingSafeEqualHex(expected, params.sig);
  } catch {
    return false;
  }
}

export async function createSignedReadUrl(storagePath: string): Promise<string | null> {
  if (!isValidPortalStoragePath(storagePath)) return null;
  try {
    const exp = Math.floor(Date.now() / 1000) + SIGNED_READ_TTL_SECONDS;
    const payload = `read\n${storagePath}\n${exp}`;
    const sig = await hmacSha256Hex(getSigningSecret(), payload);
    const query = new URLSearchParams({
      path: storagePath,
      exp: String(exp),
      sig,
    });
    return `${PORTAL_STORAGE_ENDPOINT}?${query.toString()}`;
  } catch {
    return null;
  }
}

export async function verifySignedReadUrl(params: {
  storagePath: string;
  exp: number;
  sig: string;
}): Promise<boolean> {
  if (!Number.isFinite(params.exp) || params.exp < Math.floor(Date.now() / 1000)) return false;
  if (!/^[a-f0-9]{64}$/.test(params.sig)) return false;
  try {
    const payload = `read\n${params.storagePath}\n${params.exp}`;
    const expected = await hmacSha256Hex(getSigningSecret(), payload);
    return timingSafeEqualHex(expected, params.sig);
  } catch {
    return false;
  }
}

export async function putPrivateObject(
  storagePath: string,
  body: ArrayBuffer | Uint8Array | ReadableStream,
  contentType: string
): Promise<boolean> {
  const bucket = getPrivateMediaBucket();
  if (!bucket || !isValidPortalStoragePath(storagePath)) return false;
  await bucket.put(storagePath, body, {
    httpMetadata: {
      contentType,
      cacheControl: "private, no-store",
    },
  });
  return true;
}

export async function headPrivateObject(storagePath: string): Promise<R2ObjectLike | null> {
  const bucket = getPrivateMediaBucket();
  if (!bucket || !isValidPortalStoragePath(storagePath)) return null;
  return bucket.head(storagePath);
}

export async function getPrivateObjectBytes(storagePath: string): Promise<Uint8Array | null> {
  const bucket = getPrivateMediaBucket();
  if (!bucket || !isValidPortalStoragePath(storagePath)) return null;
  const obj = await bucket.get(storagePath);
  if (!obj) return null;
  return new Uint8Array(await obj.arrayBuffer());
}

export async function hydrateDocumentsWithSignedUrls(
  docs: StudentDocument[]
): Promise<StudentDocument[]> {
  if (!docs.length) return docs;
  return Promise.all(
    docs.map(async (doc) => {
      if (!doc.file_path) return doc;
      const signedUrl = await createSignedReadUrl(doc.file_path);
      return {
        ...doc,
        file_url: signedUrl,
      };
    })
  );
}

export async function hydrateProfileVideoSignedUrl(
  profile: StudentProfile
): Promise<StudentProfile> {
  if (!profile.video_url || !profile.video_url.startsWith(STORAGE_URI_PREFIX)) {
    return profile;
  }
  const storagePath = profile.video_url.slice(STORAGE_URI_PREFIX.length);
  const signedUrl = await createSignedReadUrl(storagePath);
  return {
    ...profile,
    video_url: signedUrl || profile.video_url,
  };
}
