import { SITE_URL } from "@/lib/site";
import { findDmfPoolCandidateById } from "@/lib/candidates/dmf-pool-data";
import {
  appointmentAutoReplyTemplate,
  contactAutoReplyTemplate,
  profileInquiryAutoReplyTemplate,
} from "@/lib/email-templates";
import { mailSender, teamRecipient, telegramConfig } from "@/lib/email/routing";
import { getMailTransporter } from "@/lib/email/transporter";
import { isNotificationDeliveryEnabled } from "@/lib/env/runtime";
import { escapeHtml, escapeHtmlWithBreaks } from "@/lib/sanitize";
import { createIntakeClient } from "@/lib/supabase/intake";
import { candidateReferenceSchema } from "@/lib/validations/hiring";
import "server-only";
import { z } from "zod";
import { notificationLog } from "./notification-log";

const jobSchema = z.object({
  id: z.uuid(),
  attemptToken: z.uuid(),
  channel: z.enum(["email", "telegram", "auto_reply"]),
  kind: z.enum(["contact", "profile", "lead"]),
  payload: z.object({
    email: z.email(),
    sourcePath: z.string().optional(),
    name: z.string().optional(),
    phone: z.string().optional(),
    company: z.string().optional(),
    message: z.string().optional(),
    interest: z.string().optional(),
    candidateId: candidateReferenceSchema.optional(),
    requestPurpose: z.literal("hiring").optional(),
    service: z.string().optional(),
    headcount: z.number().optional(),
    location: z.string().optional(),
    timing: z.string().optional(),
  }),
});
type Job = z.infer<typeof jobSchema>;
type DeliveryResult = { status: "sent" | "failed" | "skipped"; error: string | null };

export async function deliverNotification(job: Job): Promise<DeliveryResult> {
  if (!isNotificationDeliveryEnabled()) {
    return { status: "skipped", error: "non_production" };
  }
  const p = job.payload;
  const poolCandidate = p.candidateId?.startsWith("dmf-pool-")
    ? findDmfPoolCandidateById(p.candidateId)
    : null;
  const code = poolCandidate?.display_code || p.candidateId?.slice(0, 8).toUpperCase();
  const appointment = job.kind === "contact" && p.sourcePath === "/termin" && !code;
  const title = appointment
    ? "Terminanfrage für Umit Elezov"
    : job.kind === "profile" || Boolean(code)
      ? `Neue Profil-Anfrage #${code}`
      : job.kind === "lead"
        ? "Neue Anfrage aus dem Chat"
        : p.requestPurpose === "hiring"
          ? "Neuer Personalbedarf"
          : "Neue Kontaktanfrage";
  try {
    if (job.channel === "telegram") {
      const telegram = telegramConfig();
      if (!telegram) return { status: "skipped", error: "telegram_not_configured" };
      // Plain text; the notification links to the admin instead of forwarding private chat text.
      const response = await fetch(`https://api.telegram.org/bot${telegram.token}/sendMessage`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        signal: AbortSignal.timeout(10000),
        body: JSON.stringify({
          chat_id: telegram.chatId,
          text: `${title}\nEine neue Anfrage wurde gespeichert. Bitte im DMF Admin prüfen.\n${SITE_URL}/admin/requests`,
        }),
      });
      const result = await response.json().catch(() => null);
      return response.ok && result?.ok === true
        ? { status: "sent", error: null }
        : { status: "failed", error: "telegram_rejected" };
    }
    const transporter = getMailTransporter();
    const from = mailSender();
    const recipient = job.channel === "auto_reply" ? p.email : teamRecipient(appointment);
    if (!transporter || !from || !recipient)
      return { status: "skipped", error: "smtp_not_configured" };
    const html =
      job.channel === "auto_reply"
        ? appointment
          ? appointmentAutoReplyTemplate(p.name || "")
          : code
            ? profileInquiryAutoReplyTemplate(p.name || p.company || "", code)
            : contactAutoReplyTemplate(p.name || "")
        : `<h2>${escapeHtml(title)}</h2><p>Name: ${escapeHtml(p.name || "–")}</p><p>E-Mail: ${escapeHtml(p.email)}</p><p>Firma: ${escapeHtml(p.company || "–")}</p><p>Telefon: ${escapeHtml(p.phone || "–")}</p><p>${escapeHtmlWithBreaks(p.message || p.interest || "–")}</p><p>Dienstleistung: ${escapeHtml(p.service || "–")} · Anzahl: ${escapeHtml(String(p.headcount || "–"))}</p><p>Einsatzort: ${escapeHtml(p.location || "–")} · Start: ${escapeHtml(p.timing || "–")}</p><p><a href="${SITE_URL}/admin/requests">Im Posteingang bearbeiten</a></p>`;
    const result = await transporter.sendMail({
      from: { name: "DMF Talents", address: from },
      to: { address: recipient, name: "" },
      ...(job.channel === "email" ? { replyTo: { address: p.email, name: "" } } : {}),
      subject:
        job.channel === "auto_reply"
          ? appointment
            ? "Ihre Terminanfrage – DMF Talents"
            : "Ihre Anfrage wurde gespeichert – DMF Talents"
          : title,
      messageId: `<${job.id}@dmf-talents.de>`,
      html,
    });
    // Acceptance of some other address is not acceptance of the intended recipient.
    return result.accepted?.some(
      (address: string | { address: string }) =>
        (typeof address === "string" ? address : address.address).toLowerCase() ===
        recipient.toLowerCase()
    )
      ? { status: "sent", error: null }
      : { status: "failed", error: "smtp_rejected" };
  } catch {
    return { status: "failed", error: "provider_unavailable" };
  }
}

export async function dispatchNotification(id: string, manual = false) {
  const db = createIntakeClient();
  const { data, error } = await db.rpc("dmf_claim_notification_retry", {
    p_id: id,
    p_manual: manual,
  });
  if (error) throw new Error("Notification claim failed");
  if (!data) return null;
  return finishClaimedNotification(data);
}

async function finishClaimedNotification(data: unknown) {
  const db = createIntakeClient();
  const job = jobSchema.parse(data);
  const result = await deliverNotification(job);
  const { data: recorded, error: saveError } = await db.rpc("dmf_finish_notification", {
    p_id: job.id,
    p_attempt_token: job.attemptToken,
    p_status: result.status,
    p_error: result.error,
  });
  if (saveError || !recorded) throw new Error("Delivery result could not be recorded");
  if (result.status === "failed") notificationLog("delivery_failed", job.id, result.error);
  return result;
}

export async function dispatchNotificationBatch() {
  if (!isNotificationDeliveryEnabled()) throw new Error("Notification worker disabled");
  const db = createIntakeClient();
  const { data, error } = await db.rpc("dmf_claim_notification_batch");
  if (error) throw new Error("Notification batch claim failed");
  const jobs = z.array(jobSchema).max(3).parse(data);
  const results = await Promise.allSettled(jobs.map(finishClaimedNotification));
  const summary = { processed: jobs.length, sent: 0, failed: 0, skipped: 0, errors: 0 };
  results.forEach((result, index) => {
    if (result.status === "fulfilled") summary[result.value.status]++;
    else {
      summary.errors++;
      notificationLog("delivery_record_failed", jobs[index].id);
    }
  });
  return summary;
}

export async function dispatchSubmission(id: string) {
  const db = createIntakeClient();
  const { data, error } = await db
    .from("notification_deliveries")
    .select("id")
    .eq("submission_id", id)
    .eq("status", "pending");
  if (error) throw new Error("Notification jobs could not be loaded");
  await Promise.all((data ?? []).map((job) => dispatchNotification(job.id)));
}
