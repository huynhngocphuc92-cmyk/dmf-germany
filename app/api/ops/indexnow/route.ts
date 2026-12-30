import { isProductionDeploy } from "@/lib/env/runtime";
import { NextResponse } from "next/server";
import { opsAuthorized, opsHeaders } from "@/lib/ops/auth";
import {
  buildIndexNowUrlList,
  INDEXNOW_HOST,
  INDEXNOW_KEY,
  INDEXNOW_KEY_LOCATION,
  submitIndexNowBatch,
} from "@/lib/seo/indexnow";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  if (!opsAuthorized(request)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401, headers: opsHeaders });
  }

  const urls = await buildIndexNowUrlList().catch(() => null);
  if (!urls)
    return NextResponse.json(
      { error: "Published pages unavailable" },
      { status: 503, headers: opsHeaders }
    );
  return NextResponse.json(
    {
      status: "ready",
      host: INDEXNOW_HOST,
      key: INDEXNOW_KEY,
      keyLocation: INDEXNOW_KEY_LOCATION,
      urlCount: urls.length,
      sampleUrls: urls.slice(0, 15),
    },
    { status: 200, headers: opsHeaders }
  );
}

export async function POST(request: Request) {
  if (!opsAuthorized(request)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401, headers: opsHeaders });
  }

  if (!isProductionDeploy()) {
    return NextResponse.json({ error: "Production only" }, { status: 403, headers: opsHeaders });
  }
  try {
    const text = await request.text();
    const parsed = text.trim() ? JSON.parse(text) : {};
    if (
      !parsed ||
      typeof parsed !== "object" ||
      Array.isArray(parsed) ||
      Object.keys(parsed).some((name) => name !== "urls") ||
      (parsed.urls !== undefined &&
        (!Array.isArray(parsed.urls) ||
          !parsed.urls.every((url: unknown) => typeof url === "string")))
    ) {
      throw new RangeError();
    }
    const summary = await submitIndexNowBatch(parsed.urls);
    return NextResponse.json(summary, { status: summary.ok ? 200 : 502, headers: opsHeaders });
  } catch (error) {
    const invalid = error instanceof SyntaxError || error instanceof RangeError;
    return NextResponse.json(
      { error: invalid ? "Invalid public URLs" : "Published pages unavailable" },
      { status: invalid ? 400 : 503, headers: opsHeaders }
    );
  }
}
