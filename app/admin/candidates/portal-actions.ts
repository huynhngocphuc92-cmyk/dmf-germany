"use server";

import { revalidatePath } from "next/cache";
import { requireAdmin } from "@/lib/auth/admin";
import { createAdminCandidate, updateAdminCandidate } from "@/lib/db/candidates";
import {
  createStudentInviteCode,
  getStudentProfileById,
  listAllStudentDocuments,
  listAllStudentLetters,
  listAllStudentProfiles,
  listStudentInviteCodes,
  reviewStudentDocument,
  updateStudentProfileRecord,
} from "@/lib/db/student-portal";
import {
  hydrateDocumentsWithSignedUrls,
  hydrateProfileVideoSignedUrl,
  STORAGE_URI_PREFIX,
} from "@/lib/portal/storage";
import { PROGRAM_TRACK_CONFIG } from "@/lib/portal/types";
import type {
  DocumentVerificationStatus,
  PortalSyncStatus,
  ProgramTrack,
  StudentDocument,
  StudentInviteCode,
  StudentMotivationLetter,
  StudentProfile,
} from "@/lib/portal/types";

export async function getAdminPortalOverview(): Promise<{
  profiles: StudentProfile[];
  documents: StudentDocument[];
  letters: StudentMotivationLetter[];
  inviteCodes: StudentInviteCode[];
}> {
  try {
    await requireAdmin();
    const [rawProfiles, rawDocs, letters, inviteCodes] = await Promise.all([
      listAllStudentProfiles(),
      listAllStudentDocuments(),
      listAllStudentLetters(),
      listStudentInviteCodes(),
    ]);

    const [profiles, documents] = await Promise.all([
      Promise.all(rawProfiles.map((p) => hydrateProfileVideoSignedUrl(p))),
      hydrateDocumentsWithSignedUrls(rawDocs),
    ]);

    return { profiles, documents, letters, inviteCodes };
  } catch {
    return {
      profiles: [],
      documents: [],
      letters: [],
      inviteCodes: [],
    };
  }
}

export async function createStudentInviteCodeAction(input: {
  code: string;
  description?: string;
  program_track?: ProgramTrack | null;
  max_uses: number;
}): Promise<{ success: boolean; error: string | null; data?: StudentInviteCode }> {
  try {
    const { user } = await requireAdmin();
    const cleanCode = input.code.trim().toUpperCase();
    if (cleanCode.length < 4 || cleanCode.length > 40) {
      return { success: false, error: "Mã học viên phải từ 4 đến 40 ký tự." };
    }

    const data = await createStudentInviteCode({
      code: cleanCode,
      description: input.description?.trim() || null,
      program_track: input.program_track || null,
      max_uses: Math.max(1, input.max_uses || 20),
      created_by: user.id,
    });

    revalidatePath("/admin/candidates");
    return { success: true, error: null, data };
  } catch {
    return { success: false, error: "Không thể tạo mã (có thể mã đã tồn tại)." };
  }
}

export async function toggleStudentAiAccessAction(
  profileId: string,
  enabled: boolean
): Promise<{ success: boolean; error: string | null }> {
  try {
    await requireAdmin();
    const updated = await updateStudentProfileRecord({
      profileId,
      patch: { ai_enabled: enabled },
      isAdmin: true,
    });
    if (!updated) return { success: false, error: "Không thể cập nhật quyền AI." };
    revalidatePath("/admin/candidates");
    return { success: true, error: null };
  } catch {
    return { success: false, error: "Lỗi phân quyền Admin." };
  }
}

export async function reviewStudentDocumentAction(params: {
  documentId: string;
  status: DocumentVerificationStatus;
  reviewerNote?: string;
}): Promise<{ success: boolean; error: string | null }> {
  try {
    const { user } = await requireAdmin();
    const ok = await reviewStudentDocument({
      documentId: params.documentId,
      status: params.status,
      reviewerNote: params.reviewerNote?.trim() || null,
      reviewedBy: user.id,
    });
    if (!ok) return { success: false, error: "Không thể cập nhật trạng thái giấy tờ." };
    revalidatePath("/admin/candidates");
    return { success: true, error: null };
  } catch {
    return { success: false, error: "Lỗi phân quyền Admin." };
  }
}

export async function syncStudentProfileToB2BCandidateAction(params: {
  profileId: string;
  syncStatus: PortalSyncStatus;
  adminFeedback?: string;
}): Promise<{
  success: boolean;
  error: string | null;
  candidateId?: string;
}> {
  try {
    const { user, db } = await requireAdmin();
    const sp = await getStudentProfileById(params.profileId);
    if (!sp) {
      return { success: false, error: "Không tìm thấy hồ sơ học viên." };
    }

    let linkedCandidateId = sp.candidate_id;

    if (params.syncStatus === "approved") {
      const mappedCategory = PROGRAM_TRACK_CONFIG[sp.program_track]?.candidateCategory || "azubi";
      const dsgvoNote = sp.dsgvo_consent_accepted
        ? `Elektronische DSGVO-Einwilligung im DMF Bewerberportal unterzeichnet am ${new Date(
            sp.dsgvo_consent_signed_at || sp.updated_at
          ).toLocaleDateString("de-DE")} in ${sp.signature_place || "Vietnam"} (Reisepass: ${
            sp.passport_number || "geprüft"
          }).`
        : null;

      if (!linkedCandidateId && sp.email) {
        const byEmail = await db
          .prepare("SELECT id FROM candidates WHERE lower(email) = lower(?) LIMIT 1")
          .bind(sp.email)
          .first<{ id: string }>();
        if (byEmail?.id) linkedCandidateId = byEmail.id;
      }

      const candidatePayload: Record<string, unknown> = {
        full_name: sp.full_name || "Bewerber DMF",
        email: sp.email,
        phone: sp.phone || null,
        date_of_birth: sp.date_of_birth || null,
        category: mappedCategory,
        profession:
          sp.target_profession || PROGRAM_TRACK_CONFIG[sp.program_track]?.labelDe || "Fachkraft",
        experience_years: sp.experience_years || 0,
        german_level: sp.german_level || "A1",
        avatar_url: sp.avatar_url || null,
        video_url:
          sp.video_url && !sp.video_url.startsWith(STORAGE_URI_PREFIX) ? sp.video_url : null,
      };
      if (dsgvoNote) candidatePayload.publication_consent_note = dsgvoNote;

      if (linkedCandidateId) {
        await updateAdminCandidate(linkedCandidateId, candidatePayload);
      } else {
        const created = await createAdminCandidate({
          ...candidatePayload,
          visa_status: false,
          is_featured: false,
          publication_status: "draft",
        });
        linkedCandidateId = created.id;
      }
    }

    await updateStudentProfileRecord({
      profileId: sp.id,
      patch: {
        candidate_id: linkedCandidateId,
        sync_status: params.syncStatus,
        admin_feedback: params.adminFeedback?.trim() || null,
        last_synced_at: new Date().toISOString(),
        last_synced_by: user.id,
      },
      isAdmin: true,
    });

    revalidatePath("/admin/candidates");
    if (linkedCandidateId) {
      revalidatePath(`/admin/candidates/${linkedCandidateId}/preview`);
    }
    revalidatePath("/portal");
    return {
      success: true,
      error: null,
      candidateId: linkedCandidateId || undefined,
    };
  } catch {
    return { success: false, error: "Lỗi xác thực khi đồng bộ Staged Sync." };
  }
}
