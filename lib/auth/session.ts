import "server-only";
import { cookies } from "next/headers";
import type { NextRequest } from "next/server";
import { getD1, newUuid, nowIso, parseJsonField, requireD1, sha256Hex, toBool } from "@/lib/db/d1";
import type { AppAccountType, AppUser, AppUserRole, UserRow } from "./types";

export const SESSION_COOKIE_NAME = "dmf_session";
const SESSION_TTL_SECONDS = 60 * 60 * 24 * 14; // 14 days

export function randomTokenHex(byteLength = 32): string {
  const bytes = crypto.getRandomValues(new Uint8Array(byteLength));
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

export function mapUserRow(row: UserRow): AppUser {
  const role: AppUserRole = row.role === "admin" ? "admin" : "user";
  const accountType: AppAccountType =
    row.account_type === "admin" || row.account_type === "employer" ? row.account_type : "student";
  return {
    id: row.id,
    email: row.email,
    role,
    account_type: accountType,
    is_anonymous: toBool(row.is_anonymous),
    email_confirmed_at: row.email_confirmed_at,
    app_metadata: { role },
    user_metadata: parseJsonField<Record<string, unknown>>(row.user_metadata, {}),
    created_at: row.created_at,
  };
}

export function sessionCookieOptions(maxAge = SESSION_TTL_SECONDS) {
  return {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax" as const,
    path: "/",
    maxAge,
  };
}

async function resolveSessionUserByToken(rawToken: string | undefined): Promise<AppUser | null> {
  if (!rawToken || !/^[a-f0-9]{64}$/.test(rawToken)) return null;
  const db = getD1();
  if (!db) return null;
  const tokenHash = await sha256Hex(rawToken);
  const now = nowIso();
  const row = await db
    .prepare(
      `SELECT u.id, u.email, u.role, u.account_type, u.is_anonymous,
              u.email_confirmed_at, u.user_metadata, u.last_sign_in_at, u.created_at, u.updated_at
       FROM auth_sessions s
       INNER JOIN users u ON u.id = s.user_id
       WHERE s.token_hash = ? AND s.expires_at > ? AND u.email_confirmed_at IS NOT NULL AND u.is_anonymous = 0
       LIMIT 1`
    )
    .bind(tokenHash, now)
    .first<UserRow>();
  return row ? mapUserRow(row) : null;
}

export async function getSessionUser(): Promise<AppUser | null> {
  try {
    const cookieStore = await cookies();
    const token = cookieStore.get(SESSION_COOKIE_NAME)?.value;
    return await resolveSessionUserByToken(token);
  } catch {
    return null;
  }
}

export async function getSessionUserFromRequest(request: NextRequest): Promise<AppUser | null> {
  const token = request.cookies.get(SESSION_COOKIE_NAME)?.value;
  return resolveSessionUserByToken(token);
}

export async function createSessionRecord(
  userId: string
): Promise<{ rawToken: string; expiresAt: string }> {
  const db = requireD1();
  const rawToken = randomTokenHex(32);
  const tokenHash = await sha256Hex(rawToken);
  const now = nowIso();
  const expiresAt = new Date(Date.now() + SESSION_TTL_SECONDS * 1000).toISOString();
  await db
    .prepare(
      `INSERT INTO auth_sessions (id, user_id, token_hash, expires_at, created_at, last_seen_at)
       VALUES (?, ?, ?, ?, ?, ?)`
    )
    .bind(newUuid(), userId, tokenHash, expiresAt, now, now)
    .run();
  return { rawToken, expiresAt };
}

export async function createSessionForUser(userId: string): Promise<string> {
  const { rawToken } = await createSessionRecord(userId);
  const cookieStore = await cookies();
  cookieStore.set(SESSION_COOKIE_NAME, rawToken, sessionCookieOptions());
  return rawToken;
}

export async function destroyCurrentSession(): Promise<void> {
  try {
    const cookieStore = await cookies();
    const rawToken = cookieStore.get(SESSION_COOKIE_NAME)?.value;
    if (rawToken && /^[a-f0-9]{64}$/.test(rawToken)) {
      const db = getD1();
      if (db) {
        const tokenHash = await sha256Hex(rawToken);
        await db.prepare("DELETE FROM auth_sessions WHERE token_hash = ?").bind(tokenHash).run();
      }
    }
  } catch {
    // Clear the local session even if D1 is temporarily unavailable.
  } finally {
    (await cookies()).set(SESSION_COOKIE_NAME, "", sessionCookieOptions(0));
  }
}

export async function deleteOtherUserSessions(
  userId: string,
  keepRawToken?: string
): Promise<void> {
  const db = requireD1();
  if (keepRawToken && /^[a-f0-9]{64}$/.test(keepRawToken)) {
    const keepHash = await sha256Hex(keepRawToken);
    await db
      .prepare("DELETE FROM auth_sessions WHERE user_id = ? AND token_hash <> ?")
      .bind(userId, keepHash)
      .run();
    return;
  }
  await db.prepare("DELETE FROM auth_sessions WHERE user_id = ?").bind(userId).run();
}
