"use server";

import { revalidatePath } from "next/cache";
import { requireAdmin } from "@/lib/auth/admin";
import {
  countNewInboxRequests,
  deleteInquiryById,
  getInquiryById,
  listInquiries,
  updateInquiryStatusById,
} from "@/lib/db/requests";
import type { Inquiry, InquiryStatus } from "./types";

export async function getInquiries(): Promise<{
  data: Inquiry[] | null;
  error: string | null;
}> {
  try {
    await requireAdmin();
    const data = await listInquiries();
    return { data, error: null };
  } catch (err) {
    console.error("Unexpected error:", err);
    return { data: [], error: "Ein unerwarteter Fehler ist aufgetreten." };
  }
}

export async function getInquiry(id: string): Promise<{
  data: Inquiry | null;
  error: string | null;
}> {
  try {
    await requireAdmin();
    const data = await getInquiryById(id);
    if (!data) return { data: null, error: "Anfrage nicht gefunden." };
    return { data, error: null };
  } catch (err) {
    console.error("Unexpected error:", err);
    return { data: null, error: "Ein unerwarteter Fehler ist aufgetreten." };
  }
}

export async function updateInquiryStatus(
  id: string,
  status: InquiryStatus
): Promise<{ success: boolean; error: string | null }> {
  try {
    await requireAdmin();
    const ok = await updateInquiryStatusById(id, status);
    if (!ok) return { success: false, error: "Anfrage nicht gefunden." };
    revalidatePath("/admin/requests");
    return { success: true, error: null };
  } catch (err) {
    console.error("Unexpected error:", err);
    return { success: false, error: "Ein unerwarteter Fehler ist aufgetreten." };
  }
}

export async function deleteInquiry(
  id: string
): Promise<{ success: boolean; error: string | null }> {
  try {
    await requireAdmin();
    const ok = await deleteInquiryById(id);
    if (!ok) return { success: false, error: "Anfrage nicht gefunden." };
    revalidatePath("/admin/requests");
    return { success: true, error: null };
  } catch (err) {
    console.error("Unexpected error:", err);
    return { success: false, error: "Ein unerwarteter Fehler ist aufgetreten." };
  }
}

export async function getNewInquiriesCount(): Promise<number> {
  try {
    await requireAdmin();
    return await countNewInboxRequests();
  } catch {
    return 0;
  }
}
