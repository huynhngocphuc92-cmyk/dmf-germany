import { NextRequest, NextResponse } from "next/server";
import { requireAdmin } from "@/lib/auth/admin";
import { adminAuthorizationResponse } from "@/lib/auth/admin-http";
import { searchLibraryImages } from "@/lib/blog/library-images";

export async function GET(request: NextRequest) {
  try {
    await requireAdmin();

    // Parse query params
    const { searchParams } = new URL(request.url);
    const query = searchParams.get("query");

    if (!query) {
      return NextResponse.json({ error: "Query parameter is required" }, { status: 400 });
    }

    return NextResponse.json({
      success: true,
      data: searchLibraryImages(query.trim()),
      source: "dmf",
    });
  } catch (error) {
    const denied = adminAuthorizationResponse(error);
    if (denied) return denied;
    console.error("Image search error:", error);
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Failed to search images" },
      { status: 500 }
    );
  }
}
