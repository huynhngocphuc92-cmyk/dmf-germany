import "server-only";
import { cookies, headers } from "next/headers";
import { checkRateLimit } from "@/lib/rate-limit";
import { isProductionDeploy } from "@/lib/env/runtime";
import { newUuid, nowIso, parseJsonField, requireD1, sha256Hex } from "@/lib/db/d1";
import { mailSender } from "@/lib/email/routing";
import { getMailTransporter } from "@/lib/email/transporter";
import { isNotificationDeliveryEnabled } from "@/lib/env/runtime";
import { escapeHtml } from "@/lib/sanitize";
import { SITE_URL } from "@/lib/site";
import { hashPassword, verifyPassword } from "./password";
import { createSessionForUser, mapUserRow, randomTokenHex, SESSION_COOKIE_NAME } from "./session";
import type { AppAccountType, AppUser, UserRow } from "./types";

const EMAIL_CONFIRM_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours
const PASSWORD_RESET_TTL_MS = 60 * 60 * 1000; // 1 hour

async function allowAuthRequest(action: "login" | "signup" | "reset", email: string) {
  if (!isProductionDeploy()) return true;
  const ip = (await headers()).get("cf-connecting-ip") || "unknown";
  const [byIp, byAccount] = await Promise.all([
    checkRateLimit(`auth:${action}:ip:${ip}`, {
      limit: action === "login" ? 20 : 5,
      windowSeconds: 60,
    }),
    checkRateLimit(`auth:${action}:email:${email}`, {
      limit: action === "login" ? 10 : 3,
      windowSeconds: 600,
    }),
  ]);
  return byIp.success && byAccount.success;
}

async function sendAuthEmail(params: {
  to: string;
  subject: string;
  html: string;
}): Promise<boolean> {
  if (!isNotificationDeliveryEnabled()) return false;
  const transporter = getMailTransporter();
  const from = mailSender();
  if (!transporter || !from) return false;
  try {
    await transporter.sendMail({
      from: { name: "DMF Talents", address: from },
      to: { address: params.to, name: "" },
      subject: params.subject,
      html: params.html,
    });
    return true;
  } catch {
    return false;
  }
}

async function createAuthToken(
  userId: string,
  tokenType: "email_confirm" | "password_reset"
): Promise<string> {
  const db = requireD1();
  const rawToken = randomTokenHex(32);
  const tokenHash = await sha256Hex(rawToken);
  const ttl = tokenType === "email_confirm" ? EMAIL_CONFIRM_TTL_MS : PASSWORD_RESET_TTL_MS;
  const now = nowIso();
  const expiresAt = new Date(Date.now() + ttl).toISOString();
  await db
    .prepare(
      `INSERT INTO auth_tokens (id, user_id, token_hash, token_type, expires_at, created_at)
       VALUES (?, ?, ?, ?, ?, ?)`
    )
    .bind(newUuid(), userId, tokenHash, tokenType, expiresAt, now)
    .run();
  return rawToken;
}

export async function signInWithPassword(
  rawEmail: string,
  password: string
): Promise<{
  user: AppUser | null;
  errorCode: "invalid_credentials" | "email_not_confirmed" | "unavailable" | null;
}> {
  try {
    const email = rawEmail.trim().toLowerCase();
    if (!email || !password || email.length > 320 || password.length > 4096)
      return { user: null, errorCode: "invalid_credentials" };
    if (!(await allowAuthRequest("login", email))) return { user: null, errorCode: "unavailable" };

    const db = requireD1();
    const row = await db
      .prepare("SELECT * FROM users WHERE lower(email) = ? LIMIT 1")
      .bind(email)
      .first<UserRow>();

    if (!row || !row.password_hash) {
      return { user: null, errorCode: "invalid_credentials" };
    }

    const ok = await verifyPassword(password, row.password_hash);
    if (!ok) {
      return { user: null, errorCode: "invalid_credentials" };
    }

    if (!row.email_confirmed_at) {
      return { user: null, errorCode: "email_not_confirmed" };
    }

    await db
      .prepare("UPDATE users SET last_sign_in_at = ?, updated_at = ? WHERE id = ?")
      .bind(nowIso(), nowIso(), row.id)
      .run();

    await createSessionForUser(row.id);
    return { user: mapUserRow(row), errorCode: null };
  } catch {
    return { user: null, errorCode: "unavailable" };
  }
}

export async function signUpWithPassword(params: {
  email: string;
  password: string;
  accountType: Exclude<AppAccountType, "admin">;
  userMetadata: Record<string, unknown>;
  nextPath: string;
}): Promise<{
  user: AppUser | null;
  requiresConfirmation: boolean;
  error: string | null;
}> {
  const email = params.email.trim().toLowerCase();
  if (
    !email.includes("@") ||
    email.length > 320 ||
    params.password.length < 8 ||
    params.password.length > 4096 ||
    !(await allowAuthRequest("signup", email))
  ) {
    return { user: null, requiresConfirmation: false, error: "invalid_input" };
  }

  const db = requireD1();
  const existing = await db
    .prepare("SELECT id FROM users WHERE lower(email) = ? LIMIT 1")
    .bind(email)
    .first<{ id: string }>();
  if (existing) {
    return {
      user: null,
      requiresConfirmation: false,
      error: "email_already_registered",
    };
  }

  const id = newUuid();
  const ts = nowIso();
  const passwordHash = await hashPassword(params.password);
  const autoConfirm = !isProductionDeploy() && !isNotificationDeliveryEnabled();
  const confirmedAt = autoConfirm ? ts : null;

  const metadata = {
    ...params.userMetadata,
    account_type: params.accountType,
  };

  await db
    .prepare(
      `INSERT INTO users (
        id, email, password_hash, role, account_type, is_anonymous,
        email_confirmed_at, user_metadata, created_at, updated_at
      ) VALUES (?, ?, ?, 'user', ?, 0, ?, ?, ?, ?)`
    )
    .bind(
      id,
      email,
      passwordHash,
      params.accountType,
      confirmedAt,
      JSON.stringify(metadata),
      ts,
      ts
    )
    .run();

  const created = await db.prepare("SELECT * FROM users WHERE id = ?").bind(id).first<UserRow>();
  if (!created) {
    return { user: null, requiresConfirmation: false, error: "create_failed" };
  }

  if (autoConfirm) {
    await createSessionForUser(id);
    return { user: mapUserRow(created), requiresConfirmation: false, error: null };
  }

  const token = await createAuthToken(id, "email_confirm");
  const confirmUrl = `${SITE_URL}/auth/callback?token=${encodeURIComponent(token)}&type=email_confirm&next=${encodeURIComponent(params.nextPath)}`;
  const sent = await sendAuthEmail({
    to: email,
    subject: "Bitte bestätigen Sie Ihre E-Mail-Adresse – DMF Talents",
    html: `<h2>Willkommen bei DMF Talents</h2><p>Bitte bestätigen Sie Ihre E-Mail-Adresse, um Ihr Konto zu aktivieren:</p><p><a href="${escapeHtml(confirmUrl)}">E-Mail-Adresse bestätigen</a></p><p>Dieser Link ist 24 Stunden gültig.</p>`,
  });

  if (!sent) {
    // A failed initial confirmation must not block a fresh registration.
    await db
      .prepare("DELETE FROM users WHERE id = ? AND email_confirmed_at IS NULL")
      .bind(id)
      .run();
    return { user: null, requiresConfirmation: false, error: "confirmation_unavailable" };
  }
  return { user: mapUserRow(created), requiresConfirmation: true, error: null };
}

export async function requestPasswordReset(rawEmail: string): Promise<{ success: boolean }> {
  const email = rawEmail.trim().toLowerCase();
  if (!email.includes("@") || email.length > 320) return { success: false };
  if (!(await allowAuthRequest("reset", email))) return { success: true };

  const db = requireD1();
  const user = await db
    .prepare("SELECT id, email FROM users WHERE lower(email) = ? AND is_anonymous = 0 LIMIT 1")
    .bind(email)
    .first<{ id: string; email: string }>();

  // Always return success to prevent user enumeration.
  if (!user) return { success: true };

  const token = await createAuthToken(user.id, "password_reset");
  const resetUrl = `${SITE_URL}/auth/callback?token=${encodeURIComponent(token)}&type=recovery&next=/auth/reset-password`;
  await sendAuthEmail({
    to: user.email,
    subject: "Passwort zurücksetzen – DMF Talents",
    html: `<h2>Passwort zurücksetzen</h2><p>Klicken Sie auf den folgenden Link, um ein neues Passwort festzulegen:</p><p><a href="${escapeHtml(resetUrl)}">Neues Passwort festlegen</a></p><p>Dieser Link ist 1 Stunde gültig.</p>`,
  });
  return { success: true };
}

export async function consumeAuthToken(
  rawToken: string,
  expectedType?: "email_confirm" | "password_reset"
): Promise<{ user: AppUser; tokenType: "email_confirm" | "password_reset" } | null> {
  if (!rawToken || !/^[a-f0-9]{64}$/.test(rawToken)) return null;
  const db = requireD1();
  const tokenHash = await sha256Hex(rawToken);
  const now = nowIso();

  const typeClause = expectedType ? "AND token_type = ?" : "";
  const bindings: unknown[] = expectedType
    ? [now, tokenHash, now, expectedType]
    : [now, tokenHash, now];

  const claimed = await db
    .prepare(
      `UPDATE auth_tokens
       SET used_at = ?
       WHERE token_hash = ? AND used_at IS NULL AND expires_at > ? ${typeClause}
       RETURNING user_id, token_type`
    )
    .bind(...bindings)
    .first<{ user_id: string; token_type: "email_confirm" | "password_reset" }>();

  if (!claimed) return null;

  await db
    .prepare(
      `UPDATE users
       SET email_confirmed_at = COALESCE(email_confirmed_at, ?),
           last_sign_in_at = ?,
           updated_at = ?
       WHERE id = ?`
    )
    .bind(now, now, now, claimed.user_id)
    .run();

  const userRow = await db
    .prepare("SELECT * FROM users WHERE id = ? LIMIT 1")
    .bind(claimed.user_id)
    .first<UserRow>();
  if (!userRow) return null;

  return { user: mapUserRow(userRow), tokenType: claimed.token_type };
}

export async function updateUserPassword(userId: string, newPassword: string): Promise<boolean> {
  if (!userId || newPassword.length < 8 || newPassword.length > 4096) return false;
  const db = requireD1();
  const hash = await hashPassword(newPassword);
  const now = nowIso();

  let keepToken: string | undefined;
  try {
    keepToken = (await cookies()).get(SESSION_COOKIE_NAME)?.value;
  } catch {
    keepToken = undefined;
  }
  const keepHash = keepToken ? await sha256Hex(keepToken) : "";
  const [res] = await db.batch([
    db
      .prepare("UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ?")
      .bind(hash, now, userId),
    db.prepare("DELETE FROM auth_tokens WHERE user_id = ?").bind(userId),
    db
      .prepare("DELETE FROM auth_sessions WHERE user_id = ? AND token_hash <> ?")
      .bind(userId, keepHash),
  ]);
  return (res.meta?.changes ?? 0) > 0;
}

export async function updateUserMetadata(
  userId: string,
  patch: Record<string, unknown>
): Promise<AppUser | null> {
  const db = requireD1();
  const current = await db
    .prepare("SELECT user_metadata FROM users WHERE id = ? LIMIT 1")
    .bind(userId)
    .first<{ user_metadata: string }>();
  if (!current) return null;

  const merged = {
    ...parseJsonField<Record<string, unknown>>(current.user_metadata, {}),
    ...patch,
  };
  await db
    .prepare("UPDATE users SET user_metadata = ?, updated_at = ? WHERE id = ?")
    .bind(JSON.stringify(merged), nowIso(), userId)
    .run();

  const updated = await db
    .prepare("SELECT * FROM users WHERE id = ? LIMIT 1")
    .bind(userId)
    .first<UserRow>();
  return updated ? mapUserRow(updated) : null;
}

export async function getUserById(userId: string): Promise<AppUser | null> {
  const db = requireD1();
  const row = await db
    .prepare("SELECT * FROM users WHERE id = ? LIMIT 1")
    .bind(userId)
    .first<UserRow>();
  return row ? mapUserRow(row) : null;
}
