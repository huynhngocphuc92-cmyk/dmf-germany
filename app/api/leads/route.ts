import { requireAdmin } from "@/lib/auth/admin";
import {
  adminAuthorizationResponse,
  adminResponseHeaders,
  parseAdminPagination,
} from "@/lib/auth/admin-http";
import { listLeads } from "@/lib/db/requests";
import { acceptIntake } from "@/lib/intake/route";
import { NextRequest, NextResponse } from "next/server";

export async function POST(request: NextRequest) {
  return acceptIntake(request, "lead");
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
    const status = searchParams.get("status");

    const { leads, total } = await listLeads({ status, limit, offset });

    return NextResponse.json(
      {
        leads,
        total,
        limit,
        offset,
      },
      { headers: adminResponseHeaders }
    );
  } catch (error) {
    const denied = adminAuthorizationResponse(error);
    if (denied) return denied;
    console.error("[Leads] GET error:", error);
    return NextResponse.json(
      { error: "Failed to fetch leads" },
      { status: 500, headers: adminResponseHeaders }
    );
  }
}
