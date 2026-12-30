"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { requireAdmin } from "@/lib/auth/admin";
import { mergeWithDmfAdminCandidates } from "@/lib/candidates/dmf-admin-pool-data";
import {
  createAdminCandidate,
  deleteAdminCandidate,
  getAdminCandidateById,
  listAdminCandidates,
  publishAdminCandidate,
  unpublishAdminCandidate,
  updateAdminCandidate,
} from "@/lib/db/candidates";
import { deleteAdminImage, uploadAdminImage } from "@/lib/media/admin-images";
import {
  candidateFormSchema,
  publicationReviewSchema,
  type PublicationReviewData,
} from "@/lib/validations/schemas";
import type { CandidateFormData, Candidate } from "./types";

export async function getCandidates(): Promise<{
  data: Candidate[] | null;
  error: string | null;
}> {
  try {
    await requireAdmin();
    const data = await listAdminCandidates();
    return { data, error: null };
  } catch (err) {
    console.error("Unexpected error:", err);
    return { data: null, error: "Ein unerwarteter Fehler ist aufgetreten." };
  }
}

export async function getAdminMergedCandidates(): Promise<{
  data: Candidate[];
  error: string | null;
}> {
  const { data, error } = await getCandidates();
  return {
    data: mergeWithDmfAdminCandidates(data),
    error,
  };
}

export async function getCandidate(id: string): Promise<{
  data: Candidate | null;
  error: string | null;
}> {
  try {
    await requireAdmin();
    const data = await getAdminCandidateById(id);
    if (!data) return { data: null, error: "Profil nicht gefunden." };
    return { data, error: null };
  } catch (err) {
    console.error("Unexpected error:", err);
    return { data: null, error: "Ein unerwarteter Fehler ist aufgetreten." };
  }
}

function invalidateCandidates(id?: string) {
  revalidatePath("/admin/candidates");
  if (id) revalidatePath(`/admin/candidates/${id}/preview`);
  revalidatePath("/");
  revalidatePath("/fuer-arbeitgeber/kandidaten");
  revalidatePath("/sitemap.xml");
}

function normalizeCandidate(data: Partial<CandidateFormData>) {
  return Object.fromEntries(
    Object.entries(data).map(([key, value]) => [
      key,
      typeof value === "string" ? value.trim() || null : value,
    ])
  );
}

export async function createCandidate(
  formData: CandidateFormData
): Promise<{ success: boolean; error: string | null; data?: Candidate }> {
  try {
    await requireAdmin();
    const parsed = candidateFormSchema.safeParse(formData);
    if (!parsed.success) return { success: false, error: parsed.error.issues[0].message };
    const data = await createAdminCandidate({
      ...normalizeCandidate(parsed.data),
      publication_status: "draft",
    });
    invalidateCandidates(data.id);
    return { success: true, error: null, data };
  } catch {
    return { success: false, error: "Profil konnte nicht gespeichert werden." };
  }
}

export async function updateCandidate(
  id: string,
  formData: Partial<CandidateFormData>
): Promise<{ success: boolean; error: string | null; data?: Candidate }> {
  try {
    await requireAdmin();
    const parsed = candidateFormSchema.partial().safeParse(formData);
    if (!z.string().uuid().safeParse(id).success || !parsed.success)
      return { success: false, error: "Bitte Profildaten prüfen." };
    const data = await updateAdminCandidate(id, normalizeCandidate(parsed.data));
    if (!data) return { success: false, error: "Profil konnte nicht gespeichert werden." };
    invalidateCandidates(id);
    return { success: true, error: null, data };
  } catch {
    return { success: false, error: "Profil konnte nicht gespeichert werden." };
  }
}

export async function publishCandidate(
  id: string,
  input: PublicationReviewData
): Promise<{ error: string | null }> {
  try {
    const { user } = await requireAdmin();
    const parsed = publicationReviewSchema.safeParse(input);
    if (!z.string().uuid().safeParse(id).success || !parsed.success)
      return { error: "Bitte Einwilligung und Gültigkeit vollständig prüfen." };

    const existing = await getAdminCandidateById(id);
    if (!existing || existing.updated_at !== parsed.data.expected_updated_at) {
      return {
        error:
          "Freigabe nicht möglich. Profil neu laden und Angaben, Musterinhalte sowie Einwilligung prüfen.",
      };
    }

    const updated = await publishAdminCandidate({
      id,
      validUntil: parsed.data.valid_until,
      consentNote: parsed.data.consent_note,
      adminUserId: user.id,
      isAdmin: true,
    });
    if (!updated) {
      return {
        error:
          "Freigabe nicht möglich. Profil neu laden und Angaben, Musterinhalte sowie Einwilligung prüfen.",
      };
    }
    invalidateCandidates(id);
    return { error: null };
  } catch {
    return { error: "Freigabe fehlgeschlagen." };
  }
}

export async function unpublishCandidate(id: string): Promise<{ error: string | null }> {
  try {
    await requireAdmin();
    if (!z.string().uuid().safeParse(id).success) return { error: "Ungültiges Profil." };
    const ok = await unpublishAdminCandidate(id);
    if (!ok) return { error: "Zurückziehen fehlgeschlagen." };
    invalidateCandidates(id);
    return { error: null };
  } catch {
    return { error: "Zurückziehen fehlgeschlagen." };
  }
}

export async function deleteCandidate(
  id: string
): Promise<{ success: boolean; error: string | null }> {
  try {
    await requireAdmin();
    const candidate = await deleteAdminCandidate(id);
    if (!candidate) {
      return { success: false, error: "Profil nicht gefunden." };
    }
    if (candidate.avatar_url) {
      await deleteAdminImage("avatars", candidate.avatar_url).catch(() =>
        console.error("[Media] avatars cleanup failed")
      );
    }
    invalidateCandidates(id);
    return { success: true, error: null };
  } catch (err) {
    console.error("Unexpected error:", err);
    return { success: false, error: "Ein unerwarteter Fehler ist aufgetreten." };
  }
}

export async function uploadAvatar(
  formData: FormData
): Promise<{ success: boolean; error: string | null; url?: string }> {
  try {
    await requireAdmin();
    const file = formData.get("file") as File;
    if (!file) return { success: false, error: "Keine Datei ausgewählt." };
    const allowedTypes = ["image/jpeg", "image/png", "image/webp"];
    if (!allowedTypes.includes(file.type)) {
      return { success: false, error: "Nur JPG, PNG und WebP Dateien sind erlaubt." };
    }
    if (file.size > 5 * 1024 * 1024) {
      return { success: false, error: "Die Datei darf maximal 5MB groß sein." };
    }
    const url = await uploadAdminImage("avatars", file);
    return { success: true, error: null, url };
  } catch (err) {
    console.error("Unexpected error:", err);
    return { success: false, error: "Ein unerwarteter Fehler ist aufgetreten." };
  }
}

export async function deleteAvatar(
  url: string
): Promise<{ success: boolean; error: string | null }> {
  try {
    await requireAdmin();
    const removed = await deleteAdminImage("avatars", url);
    return { success: removed, error: removed ? null : "Invalid image URL" };
  } catch (err) {
    console.error("Unexpected error:", err);
    return { success: false, error: "Ein unerwarteter Fehler ist aufgetreten." };
  }
}
