"use server";

import { revalidatePath } from "next/cache";
import { requireAdmin } from "@/lib/auth/admin";
import {
  deleteLeadById,
  listLeads,
  updateLeadNotesById,
  updateLeadStatusById,
} from "@/lib/db/requests";

export interface Lead {
  id: string;
  email: string;
  company: string | null;
  phone: string | null;
  interest: string | null;
  session_id: string | null;
  source: string;
  status: "new" | "contacted" | "qualified" | "converted" | "lost";
  notes: string | null;
  created_at: string;
  updated_at: string | null;
}

export interface LeadStats {
  total: number;
  new: number;
  contacted: number;
  qualified: number;
  converted: number;
  lost: number;
  thisWeek: number;
  thisMonth: number;
  conversionRate: number;
}

function sanitizeCsvCell(raw: string | null | undefined): string {
  const str = String(raw ?? "");
  const trimmed = str.trimStart();
  const safeFormula = /^[=+\-@]/.test(trimmed) ? `'${str}` : str;
  return `"${safeFormula.replace(/"/g, '""')}"`;
}

export async function getLeads(): Promise<Lead[]> {
  try {
    await requireAdmin();
    const { leads } = await listLeads();
    return leads;
  } catch {
    return [];
  }
}

export async function getLeadStats(): Promise<LeadStats> {
  const defaultStats: LeadStats = {
    total: 0,
    new: 0,
    contacted: 0,
    qualified: 0,
    converted: 0,
    lost: 0,
    thisWeek: 0,
    thisMonth: 0,
    conversionRate: 0,
  };

  try {
    await requireAdmin();
    const { leads: data } = await listLeads();

    const now = new Date();
    const weekAgo = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
    const monthAgo = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);

    return {
      total: data.length,
      new: data.filter((l) => l.status === "new").length,
      contacted: data.filter((l) => l.status === "contacted").length,
      qualified: data.filter((l) => l.status === "qualified").length,
      converted: data.filter((l) => l.status === "converted").length,
      lost: data.filter((l) => l.status === "lost").length,
      thisWeek: data.filter((l) => new Date(l.created_at) >= weekAgo).length,
      thisMonth: data.filter((l) => new Date(l.created_at) >= monthAgo).length,
      conversionRate:
        data.length > 0
          ? Math.round((data.filter((l) => l.status === "converted").length / data.length) * 100)
          : 0,
    };
  } catch {
    return defaultStats;
  }
}

export async function updateLeadStatus(id: string, status: Lead["status"]): Promise<boolean> {
  try {
    await requireAdmin();
    const ok = await updateLeadStatusById(id, status);
    if (!ok) return false;
    revalidatePath("/admin/leads");
    revalidatePath("/admin");
    return true;
  } catch {
    return false;
  }
}

export async function updateLeadNotes(id: string, notes: string): Promise<boolean> {
  try {
    await requireAdmin();
    const ok = await updateLeadNotesById(id, notes);
    if (!ok) return false;
    revalidatePath("/admin/leads");
    return true;
  } catch {
    return false;
  }
}

export async function deleteLead(id: string): Promise<boolean> {
  try {
    await requireAdmin();
    const ok = await deleteLeadById(id);
    if (!ok) return false;
    revalidatePath("/admin/leads");
    revalidatePath("/admin");
    return true;
  } catch {
    return false;
  }
}

export async function exportLeadsCSV(): Promise<string> {
  const leads = await getLeads();
  const headers = ["Email", "Company", "Phone", "Interest", "Source", "Status", "Created At"];
  const rows = leads.map((l) => [
    l.email,
    l.company || "",
    l.phone || "",
    l.interest || "",
    l.source,
    l.status,
    new Date(l.created_at).toLocaleString("de-DE"),
  ]);
  return [headers.join(","), ...rows.map((r) => r.map(sanitizeCsvCell).join(","))].join("\n");
}
