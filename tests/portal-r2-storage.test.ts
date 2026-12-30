import { afterAll, beforeAll, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
import { NextRequest } from "next/server";
import { createTestD1, createTestR2Bucket } from "./helpers/d1-test";
import { setTestD1 } from "@/lib/db/d1";
import { createSessionRecord, SESSION_COOKIE_NAME } from "@/lib/auth/session";
import {
  createSignedReadUrl,
  createSignedUploadUrl,
  normalizeStoredVideoReference,
  setTestPrivateR2,
} from "@/lib/portal/storage";
import { GET, PUT } from "@/app/api/portal/storage/route";

let handle: ReturnType<typeof createTestD1>;
let r2: ReturnType<typeof createTestR2Bucket>;
const ownerId = "00000000-0000-4000-8000-000000000020";
const otherId = "00000000-0000-4000-8000-000000000021";
const adminId = "00000000-0000-4000-8000-000000000001";

beforeAll(() => {
  handle = createTestD1();
  r2 = createTestR2Bucket();
  setTestD1(handle.d1);
  setTestPrivateR2(r2.bucket);
  const now = new Date().toISOString();
  for (const [id, email, role, acct] of [
    [adminId, "admin@dmf-talents.de", "admin", "admin"],
    [ownerId, "owner@example.invalid", "user", "student"],
    [otherId, "other@example.invalid", "user", "student"],
  ]) {
    handle.rawDb
      .prepare(
        "INSERT INTO users (id, email, role, account_type, is_anonymous, email_confirmed_at) VALUES (?, ?, ?, ?, 0, ?)"
      )
      .run(id, email, role, acct, now);
  }
});

afterAll(() => {
  setTestD1(null);
  setTestPrivateR2(null);
  handle?.close();
});

it("enforces HMAC-signed private R2 upload/read with strict ownership and admin access", async () => {
  const path = `portal/${ownerId}/passport-original-123.pdf`;
  const ownerSession = await createSessionRecord(ownerId);
  const otherSession = await createSessionRecord(otherId);
  const adminSession = await createSessionRecord(adminId);

  const uploadUrl = await createSignedUploadUrl({
    userId: ownerId,
    storagePath: path,
    mimeType: "application/pdf",
    maxBytes: 1024 * 1024,
  });
  const body = new TextEncoder().encode("%PDF-1.4 sample");

  // Other user cannot upload to owner's path
  const forbiddenPut = new NextRequest(`https://www.dmf-talents.de${uploadUrl}`, {
    method: "PUT",
    headers: {
      cookie: `${SESSION_COOKIE_NAME}=${otherSession.rawToken}`,
      "content-type": "application/pdf",
    },
    body,
  });
  expect((await PUT(forbiddenPut)).status).toBe(400);

  // Owner uploads cleanly
  const okPut = new NextRequest(`https://www.dmf-talents.de${uploadUrl}`, {
    method: "PUT",
    headers: {
      cookie: `${SESSION_COOKIE_NAME}=${ownerSession.rawToken}`,
      "content-type": "application/pdf",
    },
    body,
  });
  expect((await PUT(okPut)).status).toBe(200);

  const readUrl = await createSignedReadUrl(path);
  expect(readUrl).toBeTruthy();

  // Other student cannot read owner's file
  const deniedGet = new NextRequest(`https://www.dmf-talents.de${readUrl}`, {
    headers: { cookie: `${SESSION_COOKIE_NAME}=${otherSession.rawToken}` },
  });
  expect((await GET(deniedGet)).status).toBe(403);

  // Admin can read owner's file
  const adminGet = new NextRequest(`https://www.dmf-talents.de${readUrl}`, {
    headers: { cookie: `${SESSION_COOKIE_NAME}=${adminSession.rawToken}` },
  });
  const res = await GET(adminGet);
  expect(res.status).toBe(200);
  expect(new TextDecoder().decode(await res.arrayBuffer())).toBe("%PDF-1.4 sample");

  const tail = await GET(
    new NextRequest(`https://www.dmf-talents.de${readUrl}`, {
      headers: { cookie: `${SESSION_COOKIE_NAME}=${ownerSession.rawToken}`, range: "bytes=-6" },
    })
  );
  expect(tail.status).toBe(206);
  expect(await tail.text()).toBe("sample");
  expect(tail.headers.get("cache-control")).toContain("no-store");
  const tooLarge = await PUT(
    new NextRequest(`https://www.dmf-talents.de${uploadUrl}`, {
      method: "PUT",
      headers: { cookie: `${SESSION_COOKIE_NAME}=${ownerSession.rawToken}` },
      body: new Uint8Array(1024 * 1024 + 1),
    })
  );
  expect(tooLarge.status).toBe(413);
  // Canonical URI normalization preserves portal ownership
  expect(normalizeStoredVideoReference(readUrl, ownerId)).toBe(
    `storage://student-documents/${path}`
  );
  expect(normalizeStoredVideoReference(readUrl, otherId)).toBeNull();
});
