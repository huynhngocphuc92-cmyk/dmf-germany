import { withDeadline } from "@/lib/requests/deadline";
import {
  extractTurnstileToken,
  verifyTurnstileToken,
  type TurnstileAction,
} from "@/lib/cloudflare/turnstile";
import { checkRateLimit, getClientIp, RATE_LIMITS } from "@/lib/rate-limit";
import { findDmfPoolCandidateById } from "@/lib/candidates/dmf-pool-data";
import { createIntakeClient } from "@/lib/supabase/intake";
import {
  chatLeadIntakeSchema,
  contactIntakeSchema,
  profileIntakeSchema,
  type IntakeKind,
  type IntakePayload,
} from "@/lib/validations/intake";
import { after, NextRequest, NextResponse } from "next/server";
import { randomUUID } from "node:crypto";
import "server-only";
import { z } from "zod";
import { InvalidBody, readJsonBody } from "./body";
import { notificationLog } from "./notification-log";
import { dispatchSubmission } from "./notifications";
import { hiringIntakeSchema } from "@/lib/validations/hiring";

const INTAKE_WRITE_DEADLINE_MS = 10000;

const responseHeaders = { "Cache-Control": "no-store" };
export async function acceptIntake(
  request: NextRequest,
  route: "contact" | "profile" | "lead" | "hiring"
) {
  try {
    const body = await readJsonBody(request);
    const turnstileToken = extractTurnstileToken(body, request);
    const schema =
      route === "hiring"
        ? hiringIntakeSchema
        : route === "contact"
          ? contactIntakeSchema
          : route === "profile"
            ? profileIntakeSchema
            : chatLeadIntakeSchema;
    const parsed = schema.safeParse(body);
    if (!parsed.success)
      return NextResponse.json(
        {
          success: false,
          error: "Bitte überprüfen Sie Ihre Angaben und die Datenschutzzustimmung.",
        },
        { status: 400, headers: responseHeaders }
      );
    const key = request.headers.get("Idempotency-Key");
    if (key && !z.uuid().safeParse(key).success)
      return NextResponse.json(
        { success: false, error: "Ungültige Anfragekennung." },
        { status: 400, headers: responseHeaders }
      );
    const clientIp = getClientIp(request);
    const rate = await checkRateLimit(`intake:${clientIp}`, RATE_LIMITS.CONTACT);
    if (!rate.success)
      return NextResponse.json(
        { success: false, error: "Zu viele Anfragen. Bitte versuchen Sie es später erneut." },
        { status: 429, headers: { ...responseHeaders, "Retry-After": String(rate.resetIn) } }
      );
    const expectedAction: TurnstileAction =
      route === "hiring"
        ? "hiring"
        : route === "lead"
          ? "lead"
          : route === "profile"
            ? "profile"
            : "type" in parsed.data && parsed.data.type === "profile"
              ? "profile"
              : "contact";
    const turnstile = await verifyTurnstileToken({
      token: turnstileToken,
      expectedAction,
      remoteIp: clientIp,
    });
    if (!turnstile.ok)
      return NextResponse.json(
        {
          success: false,
          error: "Sicherheitsprüfung fehlgeschlagen. Bitte bestätigen Sie die Prüfung erneut.",
        },
        { status: 403, headers: responseHeaders }
      );
    const rawPayload: IntakePayload =
      route === "hiring" ? { ...parsed.data, requestPurpose: "hiring" } : parsed.data;
    const isPoolCandidate = Boolean(rawPayload.candidateId?.startsWith("dmf-pool-"));
    const poolCandidate =
      isPoolCandidate && rawPayload.candidateId
        ? findDmfPoolCandidateById(rawPayload.candidateId)
        : null;
    if (isPoolCandidate && !poolCandidate) {
      return NextResponse.json(
        {
          success: false,
          error: "Dieses Kandidatenprofil ist nicht mehr verfügbar.",
        },
        { status: 400, headers: responseHeaders }
      );
    }
    const poolPrefix = poolCandidate
      ? `[Kandidat #${poolCandidate.display_code || poolCandidate.id} • ${poolCandidate.id}] `
      : "";
    const payload: IntakePayload =
      poolCandidate && rawPayload.message && !rawPayload.message.includes(poolCandidate.id)
        ? { ...rawPayload, message: `${poolPrefix}${rawPayload.message}`.slice(0, 10000) }
        : rawPayload;
    const kind: IntakeKind = isPoolCandidate
      ? "contact"
      : route === "hiring"
        ? payload.candidateId
          ? "profile"
          : "contact"
        : route === "contact"
          ? payload.type || "contact"
          : route;
    const id = key || randomUUID(); // Compatibility with already-open pre-release forms.
    const db = createIntakeClient();
    const { data, error } = await withDeadline(
      (signal) =>
        db
          .rpc("dmf_receive_intake", {
            p_id: id,
            p_kind: kind,
            p_payload: payload,
          })
          .abortSignal(signal),
      INTAKE_WRITE_DEADLINE_MS
    );
    if (error) {
      const status = error.code === "23505" ? 409 : error.code === "P0002" ? 400 : 503;
      return NextResponse.json(
        {
          success: false,
          error:
            status === 409
              ? "Die Anfragekennung wurde bereits verwendet. Bitte laden Sie das Formular neu."
              : status === 400
                ? "Dieses Kandidatenprofil ist nicht mehr verfügbar."
                : "Anfrage konnte nicht gespeichert werden. Bitte versuchen Sie es erneut.",
        },
        { status, headers: responseHeaders }
      );
    }
    if (!data || typeof data.duplicate !== "boolean") throw new Error("Invalid intake receipt");
    if (!data.duplicate)
      after(async () => {
        try {
          await dispatchSubmission(id);
        } catch {
          notificationLog("submission_dispatch_deferred", id);
        }
      });
    return NextResponse.json(
      {
        success: true,
        saved: true,
        accepted: true,
        duplicate: data.duplicate,
        requestId: id,
        message: "Ihre Anfrage wurde gespeichert. Unser Team meldet sich bei Ihnen.",
      },
      {
        headers:
          !data.duplicate && request.headers.get("X-DMF-Analytics") === "1"
            ? {
                ...responseHeaders,
                "X-DMF-Conversion":
                  route === "contact" && payload.sourcePath === "/termin" ? "appointment" : route,
              }
            : responseHeaders,
      }
    );
  } catch (error) {
    if (error instanceof InvalidBody)
      return NextResponse.json(
        { success: false, error: "Ungültige oder zu große Anfrage." },
        { status: error.status, headers: responseHeaders }
      );
    return NextResponse.json(
      {
        success: false,
        error: "Anfrage konnte nicht gespeichert werden. Bitte versuchen Sie es später erneut.",
      },
      { status: 503, headers: responseHeaders }
    );
  }
}
