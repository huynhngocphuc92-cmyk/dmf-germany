"use server";

import type { GermanLevel } from "@/app/admin/candidates/types";
import { requireAdmin } from "@/lib/auth/admin";
import { listAdminCandidates } from "@/lib/db/candidates";
import {
  listAllStudentDocuments,
  listAllStudentLetters,
  listAllStudentProfiles,
} from "@/lib/db/student-portal";
import { generateDin5008MotivationLetter } from "@/lib/portal/ai-service";
import { hydrateDocumentsWithSignedUrls, hydrateProfileVideoSignedUrl } from "@/lib/portal/storage";
import type {
  ProgramTrack,
  StudentDocument,
  StudentMotivationLetter,
  StudentProfile,
} from "@/lib/portal/types";

function mapB2BCandidateToFallbackProfile(
  c: Awaited<ReturnType<typeof listAdminCandidates>>[number]
): StudentProfile {
  const validTracks: ProgramTrack[] = ["azubi", "skilled", "studium", "seasonal"];
  const track: ProgramTrack = validTracks.includes(c.category as ProgramTrack)
    ? (c.category as ProgramTrack)
    : "azubi";

  const validLevels: GermanLevel[] = ["A1", "A2", "B1", "B2", "C1", "C2"];
  const level: GermanLevel = validLevels.includes(c.german_level as GermanLevel)
    ? (c.german_level as GermanLevel)
    : "B1";

  const parts = (c.full_name || "").trim().split(/\s+/);
  const familyName = parts[0] || "";
  const givenName = parts.length > 1 ? parts.slice(1).join(" ") : "";

  return {
    id: `b2b-${c.id}`,
    user_id: c.id,
    candidate_id: c.id,
    program_track: track,
    ai_enabled: true,
    invite_code_used: "B2B-CANDIDATE",
    full_name: c.full_name,
    given_name: givenName,
    family_name: familyName,
    email: c.email || "kandidat@dmf-talents.de",
    phone: c.phone || "",
    date_of_birth: null,
    place_of_birth: "Vietnam",
    nationality: "Vietnamesisch",
    marital_status: "Ledig",
    passport_number: "",
    passport_expiry: null,
    address_street: "",
    address_city: "Ho-Chi-Minh-Stadt",
    address_country: "Vietnam",
    avatar_url: c.avatar_url ?? null,
    target_profession: c.profession || "",
    experience_years: c.experience_years || 0,
    german_level: level,
    education_history: [],
    work_experience: [],
    language_skills: [
      {
        languageVn: "Tiếng Việt",
        languageDe: "Vietnamesisch",
        level: "Muttersprache",
        provider: "",
      },
      { languageVn: "Tiếng Đức", languageDe: "Deutsch", level, provider: "" },
    ],
    special_skills: {
      drivingLicenseDe: "",
      edvSkillsDe: "",
      professionalSkillsDe: "",
      hobbiesDe: "",
    },
    video_url: c.video_url ?? null,
    interview_script_de: "",
    interview_qa: [],
    signature_data_url: null,
    signature_place: "Ho-Chi-Minh-Stadt",
    signature_updated_at: null,
    dsgvo_consent_accepted: false,
    dsgvo_consent_signed_at: null,
    vollmacht_accepted: false,
    vollmacht_signed_at: null,
    vollmacht_employer_name: "",
    sync_status: "approved",
    admin_feedback: c.notes ?? null,
    last_synced_at: c.updated_at,
    last_synced_by: null,
    created_at: c.created_at,
    updated_at: c.updated_at,
  };
}

export async function getRequestDossierBundle(): Promise<{
  profiles: StudentProfile[];
  documents: StudentDocument[];
  letters: StudentMotivationLetter[];
}> {
  try {
    await requireAdmin();
    const [rawPortalProfiles, rawDocs, letters, candidates] = await Promise.all([
      listAllStudentProfiles(),
      listAllStudentDocuments(),
      listAllStudentLetters(),
      listAdminCandidates(),
    ]);

    const [portalProfiles, hydratedDocs] = await Promise.all([
      Promise.all(rawPortalProfiles.map((p) => hydrateProfileVideoSignedUrl(p))),
      hydrateDocumentsWithSignedUrls(rawDocs),
    ]);

    const linkedCandidateIds = new Set(
      portalProfiles.map((p) => p.candidate_id).filter((id): id is string => Boolean(id))
    );

    const b2bFallbacks = candidates
      .filter((c) => !linkedCandidateIds.has(c.id))
      .map(mapB2BCandidateToFallbackProfile);

    return {
      profiles: [...portalProfiles, ...b2bFallbacks],
      documents: hydratedDocs,
      letters,
    };
  } catch {
    return {
      profiles: [],
      documents: [],
      letters: [],
    };
  }
}

export async function tailorRequestAnschreibenAction(input: {
  profile: StudentProfile;
  companyName: string;
  contactPerson: string;
  workLocation: string;
  startWindow: string;
  inquiryMessage: string;
}): Promise<{
  success: boolean;
  error: string | null;
  data?: {
    subject_de: string;
    salutation_de: string;
    body_de: string;
    closing_de: string;
  };
}> {
  try {
    await requireAdmin();
    const generated = await generateDin5008MotivationLetter({
      profile: input.profile,
      targetCompanyName: input.companyName || "Ausbildungs- und Fachkräftebetrieb",
      targetCity: input.workLocation || "Deutschland",
      targetContactPerson: input.contactPerson || "",
      targetPositionDe: input.profile.target_profession || "Fachkraft / Auszubildende(r)",
      answers: {
        whyProfessionVn: `Đam mê phát triển sự nghiệp trong ngành ${input.profile.target_profession || "chuyên môn"} tại Đức.`,
        practicalExperienceVn:
          input.profile.work_experience[0]?.tasksDe ||
          input.profile.education_history[0]?.degreeDe ||
          "Đã được đào tạo bài bản về tiếng Đức và kỹ năng thực hành nghề tại DMF Vietnam Academy.",
        whyGermanyAndCompanyVn: `Đặc biệt ấn tượng với môi trường làm việc chuyên nghiệp của ${input.companyName || "Quý doanh nghiệp"} tại ${input.workLocation || "Đức"}. ${input.inquiryMessage ? `Đáp ứng nhu cầu: ${input.inquiryMessage.slice(0, 160)}` : ""}`,
        personalStrengthsVn:
          input.profile.special_skills?.professionalSkillsDe ||
          "Đúng giờ, kỷ luật, tinh thần học hỏi cao và làm việc nhóm tốt.",
        futurePlanVn: "Gắn bó lâu dài và đóng góp tích cực cho sự phát triển của doanh nghiệp.",
        earliestStartDateDe: input.startWindow || "01.09.2026",
      },
    });

    return {
      success: true,
      error: null,
      data: generated,
    };
  } catch {
    return {
      success: false,
      error: "Không thể khởi tạo Anschreiben tự động cho doanh nghiệp này.",
    };
  }
}
