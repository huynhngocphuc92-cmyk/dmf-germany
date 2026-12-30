import { NextRequest, NextResponse } from "next/server";
import { isAdminUser } from "@/lib/auth/admin-policy";
import { getSessionUserFromRequest } from "@/lib/auth/session";
import {
  getPrivateMediaBucket,
  isValidPortalStoragePath,
  putPrivateObject,
  type R2ObjectBodyLike,
  verifySignedReadUrl,
  verifySignedUploadUrl,
} from "@/lib/portal/storage";

const ALLOWED_MIME_TYPES = new Set([
  "application/pdf",
  "image/jpeg",
  "image/png",
  "image/webp",
  "video/webm",
  "video/mp4",
]);

const MAX_ALLOWED_BYTES = 50 * 1024 * 1024; // 50 MB hard cap

const PRIVATE_HEADERS = {
  "Cache-Control": "private, no-store",
  "X-Content-Type-Options": "nosniff",
};

export async function PUT(request: NextRequest) {
  const user = await getSessionUserFromRequest(request);
  if (!user || user.is_anonymous) {
    return NextResponse.json(
      { error: "Authentication required" },
      { status: 401, headers: PRIVATE_HEADERS }
    );
  }

  const sp = request.nextUrl.searchParams;
  const storagePath = sp.get("path") || "";
  const mime = (sp.get("mime") || "").split(";")[0]?.trim() || "";
  const maxBytes = Number.parseInt(sp.get("max") || "0", 10);
  const exp = Number.parseInt(sp.get("exp") || "0", 10);
  const sig = sp.get("sig") || "";

  if (
    !isValidPortalStoragePath(storagePath) ||
    !storagePath.startsWith(`portal/${user.id}/`) ||
    !ALLOWED_MIME_TYPES.has(mime) ||
    !Number.isFinite(maxBytes) ||
    maxBytes <= 0 ||
    maxBytes > MAX_ALLOWED_BYTES
  ) {
    return NextResponse.json(
      { error: "Invalid upload target" },
      { status: 400, headers: PRIVATE_HEADERS }
    );
  }

  const valid = await verifySignedUploadUrl({
    userId: user.id,
    storagePath,
    mimeType: mime,
    maxBytes,
    exp,
    sig,
  });
  if (!valid) {
    return NextResponse.json(
      { error: "Invalid or expired upload signature" },
      { status: 403, headers: PRIVATE_HEADERS }
    );
  }

  const contentLength = Number.parseInt(request.headers.get("content-length") || "0", 10);
  if (!Number.isSafeInteger(contentLength) || contentLength < 0 || contentLength > maxBytes) {
    return NextResponse.json(
      { error: "File exceeds maximum allowed size" },
      { status: 413, headers: PRIVATE_HEADERS }
    );
  }

  // Browser streams can arrive without Content-Length. Enforce the signed limit
  // while reading so an oversized upload cannot fill the Worker heap.
  const reader = request.body?.getReader();
  if (!reader)
    return NextResponse.json(
      { error: "Missing upload" },
      { status: 400, headers: PRIVATE_HEADERS }
    );
  const rawBody = new Uint8Array(maxBytes);
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (size + value.byteLength > maxBytes) {
        await reader.cancel();
        return NextResponse.json(
          { error: "File exceeds maximum allowed size" },
          { status: 413, headers: PRIVATE_HEADERS }
        );
      }
      rawBody.set(value, size);
      size += value.byteLength;
    }
  } finally {
    reader.releaseLock();
  }
  if (!size)
    return NextResponse.json({ error: "Empty upload" }, { status: 400, headers: PRIVATE_HEADERS });
  const saved = await putPrivateObject(storagePath, rawBody.subarray(0, size), mime);
  if (!saved) {
    return NextResponse.json(
      { error: "Private storage unavailable" },
      { status: 503, headers: PRIVATE_HEADERS }
    );
  }

  return NextResponse.json(
    { success: true, storagePath },
    { status: 200, headers: PRIVATE_HEADERS }
  );
}

export async function GET(request: NextRequest) {
  const user = await getSessionUserFromRequest(request);
  if (!user || user.is_anonymous) {
    return NextResponse.json(
      { error: "Authentication required" },
      { status: 401, headers: PRIVATE_HEADERS }
    );
  }

  const sp = request.nextUrl.searchParams;
  const storagePath = sp.get("path") || "";
  const exp = Number.parseInt(sp.get("exp") || "0", 10);
  const sig = sp.get("sig") || "";

  if (!isValidPortalStoragePath(storagePath)) {
    return NextResponse.json(
      { error: "Invalid storage path" },
      { status: 400, headers: PRIVATE_HEADERS }
    );
  }

  const isOwner = storagePath.startsWith(`portal/${user.id}/`);
  if (!isOwner && !isAdminUser(user)) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403, headers: PRIVATE_HEADERS });
  }

  const valid = await verifySignedReadUrl({ storagePath, exp, sig });
  if (!valid) {
    return NextResponse.json(
      { error: "Invalid or expired download link" },
      { status: 403, headers: PRIVATE_HEADERS }
    );
  }

  const bucket = getPrivateMediaBucket();
  if (!bucket) {
    return NextResponse.json(
      { error: "Private storage unavailable" },
      { status: 503, headers: PRIVATE_HEADERS }
    );
  }

  const rangeHeader = request.headers.get("range");
  let obj: R2ObjectBodyLike | null;
  let status = 200;
  let contentRange: string | null = null;

  if (rangeHeader) {
    const head = await bucket.head(storagePath);
    if (!head) {
      return NextResponse.json({ error: "Not found" }, { status: 404, headers: PRIVATE_HEADERS });
    }
    const match = /^bytes=(\d*)-(\d*)$/.exec(rangeHeader.trim());
    if (match) {
      const suffix = !match[1] && !!match[2];
      const start = suffix
        ? Math.max(0, head.size - Number(match[2]))
        : Number.parseInt(match[1], 10);
      const end = !suffix && match[2] ? Math.min(Number(match[2]), head.size - 1) : head.size - 1;
      if (start >= 0 && end >= start && start < head.size) {
        const length = end - start + 1;
        obj = await bucket.get(storagePath, { range: { offset: start, length } });
        status = 206;
        contentRange = `bytes ${start}-${end}/${head.size}`;
      } else {
        return new NextResponse(null, {
          status: 416,
          headers: { ...PRIVATE_HEADERS, "Content-Range": `bytes */${head.size}` },
        });
      }
    } else {
      obj = await bucket.get(storagePath);
    }
  } else {
    obj = await bucket.get(storagePath);
  }

  if (!obj) {
    return NextResponse.json({ error: "Not found" }, { status: 404, headers: PRIVATE_HEADERS });
  }

  const headers = new Headers(PRIVATE_HEADERS);
  headers.set("Content-Type", obj.httpMetadata?.contentType || "application/octet-stream");
  headers.set("Accept-Ranges", "bytes");
  if (contentRange) {
    headers.set("Content-Range", contentRange);
  }
  const safeSize =
    obj.range && "length" in obj.range && obj.range.length !== undefined
      ? obj.range.length
      : obj.size;
  headers.set("Content-Length", String(safeSize));

  return new NextResponse(obj.body as unknown as BodyInit, {
    status,
    headers,
  });
}
