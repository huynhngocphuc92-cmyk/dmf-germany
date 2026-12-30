import { NextResponse, type NextRequest } from "next/server";
import { consumeAuthToken } from "@/lib/auth/service";
import { createSessionRecord, SESSION_COOKIE_NAME, sessionCookieOptions } from "@/lib/auth/session";
import { ensureStudentProfile, redeemStudentInviteCode } from "@/lib/db/student-portal";
import type { ProgramTrack } from "@/lib/portal/types";

function sanitizeNextPath(rawNext: string | null, fallback = "/portal"): string {
  if (!rawNext) return fallback;
  const trimmed = rawNext.trim();
  if (!trimmed.startsWith("/") || trimmed.startsWith("//") || trimmed.includes("\\")) {
    return fallback;
  }
  return trimmed;
}

export async function GET(request: NextRequest) {
  const { searchParams, origin } = new URL(request.url);
  const rawToken = searchParams.get("token") || searchParams.get("token_hash") || "";
  const typeParam = searchParams.get("type");
  const requestedNext = searchParams.get("next");

  const expectedType =
    typeParam === "recovery" || typeParam === "password_reset"
      ? "password_reset"
      : typeParam === "email_confirm" || typeParam === "signup"
        ? "email_confirm"
        : undefined;

  const consumed = await consumeAuthToken(rawToken, expectedType).catch(() => null);

  if (!consumed) {
    const fallbackLogin = requestedNext?.startsWith("/fuer-arbeitgeber/datenraum")
      ? "/fuer-arbeitgeber/datenraum?error=confirmation_failed"
      : "/portal/login?error=confirmation_failed";
    return NextResponse.redirect(new URL(fallbackLogin, origin));
  }

  const { user, tokenType } = consumed;
  const { rawToken: sessionToken } = await createSessionRecord(user.id);

  if (tokenType === "password_reset") {
    const res = NextResponse.redirect(new URL("/auth/reset-password", origin));
    res.cookies.set(SESSION_COOKIE_NAME, sessionToken, sessionCookieOptions());
    return res;
  }

  const isEmployer =
    user.account_type === "employer" || user.user_metadata?.account_type === "employer";
  const defaultDestination = isEmployer ? "/fuer-arbeitgeber/datenraum" : "/portal";
  const destination = sanitizeNextPath(requestedNext, defaultDestination);

  if (!user.is_anonymous && !isEmployer) {
    try {
      const fullName =
        typeof user.user_metadata?.full_name === "string"
          ? user.user_metadata.full_name.trim()
          : "";
      const phone =
        typeof user.user_metadata?.phone === "string" ? user.user_metadata.phone.trim() : "";
      const rawTrack =
        typeof user.user_metadata?.program_track === "string"
          ? user.user_metadata.program_track
          : "azubi";
      const programTrack: ProgramTrack = ["azubi", "skilled", "studium", "seasonal"].includes(
        rawTrack
      )
        ? (rawTrack as ProgramTrack)
        : "azubi";

      await ensureStudentProfile({
        userId: user.id,
        fullName,
        email: user.email || "",
        phone,
        programTrack,
      });

      const pendingCode =
        typeof user.user_metadata?.pending_invite_code === "string"
          ? user.user_metadata.pending_invite_code.trim()
          : "";
      if (pendingCode) {
        await redeemStudentInviteCode(user.id, pendingCode, user.is_anonymous);
      }
    } catch {
      // Fallback is handled inside getOrCreateStudentPortalBundle
    }
  }

  const res = NextResponse.redirect(new URL(destination, origin));
  res.cookies.set(SESSION_COOKIE_NAME, sessionToken, sessionCookieOptions());
  return res;
}
