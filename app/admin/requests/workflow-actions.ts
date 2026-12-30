"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { requireAdmin } from "@/lib/auth/admin";
import { DbConstraintError } from "@/lib/db/d1";
import {
  getRequestInboxDetail,
  listRequestAssignees,
  queryRequestInbox,
  saveRequestWorkflowRecord,
} from "@/lib/db/requests";
import { inboxFilterSchema, workflowSchema } from "@/lib/validations/request-workflow";
import type { InboxRequest, RequestOwner } from "./inbox-types";

export async function getRequestInbox(input: unknown) {
  const filters = inboxFilterSchema.parse(input);
  try {
    const { user } = await requireAdmin();
    const { rows, total, owners } = await queryRequestInbox(filters, user.id);
    return {
      rows,
      total,
      owners,
      error: null,
    };
  } catch {
    return {
      rows: [] as InboxRequest[],
      total: 0,
      owners: [] as RequestOwner[],
      error: "Anfragen konnten nicht geladen werden. Bitte erneut versuchen.",
    };
  }
}

export async function getRequestDetail(source: string, id: string) {
  const { user } = await requireAdmin();
  if (!z.enum(["inquiry", "lead"]).safeParse(source).success || !z.uuid().safeParse(id).success)
    return null;
  const [record, owners] = await Promise.all([
    getRequestInboxDetail(source as "inquiry" | "lead", id),
    listRequestAssignees(),
  ]);
  if (!record) return null;
  return {
    record,
    owners,
    userId: user.id,
  };
}

export async function saveRequestWorkflow(
  input: unknown
): Promise<{ success: boolean; error: string | null }> {
  try {
    await requireAdmin();
    const parsed = workflowSchema.safeParse(input);
    if (!parsed.success)
      return { success: false, error: "Bitte prüfen Sie Status, Zuständigkeit und Wiedervorlage." };
    const p = parsed.data;
    const saved = await saveRequestWorkflowRecord({
      source: p.source,
      id: p.id,
      version: p.version,
      status: p.status,
      assignedTo: p.assignedTo || null,
      followUpOn: p.followUpOn || null,
      nextAction: p.nextAction || null,
      notes: p.notes || null,
    });
    if (!saved)
      return {
        success: false,
        error:
          "Die Anfrage wurde inzwischen geändert. Bitte laden Sie sie neu und prüfen Sie Ihre Eingaben.",
      };
    revalidatePath("/admin/requests", "layout");
    revalidatePath("/admin/leads");
    revalidatePath("/admin");
    return { success: true, error: null };
  } catch (err) {
    if (err instanceof DbConstraintError) {
      return {
        success: false,
        error:
          "Speichern fehlgeschlagen. Prüfen Sie, ob die zuständige Person weiterhin Admin ist.",
      };
    }
    return { success: false, error: "Speichern nicht möglich. Bitte prüfen Sie Ihre Anmeldung." };
  }
}
