import { withDeadline } from "@/lib/requests/deadline";
import { requireAdmin } from "@/lib/auth/admin";
import {
  adminAuthorizationResponse,
  adminResponseHeaders,
  parseAdminPagination,
} from "@/lib/auth/admin-http";
import { DbConstraintError } from "@/lib/db/d1";
import { saveChatSession } from "@/lib/db/intake";
import { listChatSessions } from "@/lib/db/requests";
import { InvalidBody, readJsonBody } from "@/lib/intake/body";
import { checkRateLimit, getClientIp, RATE_LIMITS } from "@/lib/rate-limit";
import { chatHistorySchema } from "@/lib/validations/public-intake";
import { NextRequest, NextResponse } from "next/server";
import { randomBytes } from "node:crypto";

const OWNER_COOKIE = "dmf_chat_owner";

export async function POST(request: NextRequest) {
  let body: unknown;
  try {
    body = await readJsonBody(request, 1000000);
  } catch (error) {
    return NextResponse.json(
      { error: "Invalid chat history" },
      { status: error instanceof InvalidBody ? error.status : 400 }
    );
  }
  const parsed = chatHistorySchema.safeParse(body);
  if (!parsed.success) return NextResponse.json({ error: "Invalid chat history" }, { status: 400 });
  const { sessionId, messages, leadData } = parsed.data;
  const existingToken = request.cookies.get(OWNER_COOKIE)?.value;
  const ownerToken =
    existingToken && /^[a-f0-9]{64}$/.test(existingToken)
      ? existingToken
      : randomBytes(32).toString("hex");
  try {
    const rate = await checkRateLimit(`history:${getClientIp(request)}`, RATE_LIMITS.API);
    if (!rate.success)
      return NextResponse.json(
        { error: "Too many requests" },
        { status: 429, headers: { "Retry-After": String(rate.resetIn) } }
      );
    const saved = await withDeadline(
      () =>
        saveChatSession({
          sessionId,
          ownerToken,
          messages,
          leadData: leadData ?? {},
        }),
      3000
    );
    if (!saved)
      return NextResponse.json({ error: "Chat session ownership required" }, { status: 403 });
    const response = NextResponse.json(
      { success: true, saved: true },
      { headers: adminResponseHeaders }
    );
    response.cookies.set(OWNER_COOKIE, ownerToken, {
      httpOnly: true,
      secure: process.env.NODE_ENV === "production" || process.env.INTAKE_TEST_BACKEND === "true",
      sameSite: "lax",
      path: "/api/chat/history",
      maxAge: 60 * 60 * 24 * 30,
    });
    return response;
  } catch (error) {
    if (error instanceof DbConstraintError) {
      return NextResponse.json({ error: "Invalid chat history" }, { status: 400 });
    }
    return NextResponse.json({ error: "Chat could not be saved" }, { status: 503 });
  }
}

export async function GET(request: NextRequest) {
  try {
    await requireAdmin();

    const { searchParams } = new URL(request.url);
    const pagination = parseAdminPagination(searchParams);
    if (!pagination.success) {
      return NextResponse.json(
        { error: "Invalid pagination" },
        { status: 400, headers: adminResponseHeaders }
      );
    }
    const { limit, offset } = pagination.data;

    const { sessions, total } = await listChatSessions({ limit, offset });

    return NextResponse.json(
      {
        sessions,
        total,
        limit,
        offset,
      },
      { headers: adminResponseHeaders }
    );
  } catch (error) {
    const denied = adminAuthorizationResponse(error);
    if (denied) return denied;
    console.error("[ChatHistory] GET error:", error);
    return NextResponse.json(
      { error: "Failed to fetch chat history" },
      { status: 500, headers: adminResponseHeaders }
    );
  }
}
