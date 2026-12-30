"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { isAdminUser } from "@/lib/auth/admin-policy";
import { signInWithPassword, signUpWithPassword } from "@/lib/auth/service";
import { destroyCurrentSession, getSessionUser } from "@/lib/auth/session";
import { workersAIEnabled } from "@/lib/cloudflare/services";
import {
  createStudentMotivationLetter,
  deleteStudentMotivationLetter,
  ensureStudentProfile,
  getStudentProfileByUserId,
  listStudentDocumentsByProfile,
  listStudentLettersByProfile,
  redeemStudentInviteCode as redeemStudentInviteCodeDb,
  updateStudentMotivationLetter,
  updateStudentProfileRecord,
  upsertStudentDocument,
} from "@/lib/db/student-portal";
import { mailSender, teamRecipient, telegramConfig } from "@/lib/email/routing";
import { getMailTransporter } from "@/lib/email/transporter";
import { isNotificationDeliveryEnabled } from "@/lib/env/runtime";
import {
  evaluateStudentInterviewAnswer,
  generateDin5008MotivationLetter,
  generateInterviewPrepKit,
  inspectStudentDocument,
  translateAndStandardizeCVEntries,
} from "@/lib/portal/ai-service";
import {
  legalSignatureSchema,
  studentMotivationLetterSchema,
  studentProfileUpdateSchema,
} from "@/lib/portal/schemas";
import {
  createSignedReadUrl,
  createSignedUploadUrl,
  getPrivateObjectBytes,
  headPrivateObject,
  hydrateDocumentsWithSignedUrls,
  hydrateProfileVideoSignedUrl,
  isValidPortalStoragePath,
  normalizeStoredVideoReference,
  putPrivateObject,
  sanitizeStorageFileName,
  STORAGE_URI_PREFIX,
} from "@/lib/portal/storage";
import {
  DOCUMENT_CHECKLIST_CONFIG,
  type DocumentTypeKey,
  type DocumentVariant,
  type InterviewAnswerEvaluation,
  type ProgramTrack,
  type StudentDocument,
  type StudentMotivationLetter,
  type StudentProfile,
} from "@/lib/portal/types";
import { checkRateLimit, RATE_LIMITS } from "@/lib/rate-limit";
import { escapeHtml } from "@/lib/sanitize";
import { SITE_URL } from "@/lib/site";

const ALLOWED_DOC_MIME_TYPES = [
  "application/pdf",
  "image/jpeg",
  "image/png",
  "image/webp",
] as const;
const ALLOWED_VIDEO_MIME_TYPES = ["video/webm", "video/mp4"] as const;
const MAX_DOC_BYTES = 10 * 1024 * 1024; // 10MB
const MAX_VIDEO_BYTES = 50 * 1024 * 1024; // 50MB
const VALID_DOC_TYPES = new Set<string>(DOCUMENT_CHECKLIST_CONFIG.map((d) => d.docType));

function buildDefaultProfile(user: {
  id: string;
  email?: string;
  user_metadata?: Record<string, unknown>;
}): StudentProfile {
  const fullName =
    typeof user.user_metadata?.full_name === "string" ? user.user_metadata.full_name.trim() : "";
  const track =
    typeof user.user_metadata?.program_track === "string" &&
    ["azubi", "skilled", "studium", "seasonal"].includes(user.user_metadata.program_track)
      ? (user.user_metadata.program_track as ProgramTrack)
      : "azubi";

  return {
    id: user.id,
    user_id: user.id,
    candidate_id: null,
    program_track: track,
    ai_enabled: false,
    invite_code_used: null,
    full_name: fullName,
    given_name: "",
    family_name: "",
    email: user.email || "",
    phone: typeof user.user_metadata?.phone === "string" ? user.user_metadata.phone.trim() : "",
    date_of_birth: null,
    place_of_birth: "",
    nationality: "Vietnamesisch",
    marital_status: "Ledig",
    passport_number: "",
    passport_expiry: null,
    address_street: "",
    address_city: "",
    address_country: "Vietnam",
    avatar_url: null,
    target_profession: "",
    experience_years: 0,
    german_level: "A1",
    education_history: [],
    work_experience: [],
    language_skills: [
      { languageDe: "Vietnamesisch", languageVn: "Tiếng Việt", level: "Muttersprache" },
    ],
    special_skills: {
      drivingLicenseDe: "",
      edvSkillsDe: "",
      professionalSkillsDe: "",
      hobbiesDe: "",
    },
    video_url: null,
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
    sync_status: "draft",
    admin_feedback: null,
    last_synced_at: null,
    last_synced_by: null,
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
  };
}

function normalizeProfileRow(
  existingProfile: Partial<StudentProfile>,
  fallbackProfile: StudentProfile
): StudentProfile {
  return {
    ...fallbackProfile,
    ...(existingProfile as StudentProfile),
    education_history: Array.isArray(existingProfile.education_history)
      ? existingProfile.education_history
      : [],
    work_experience: Array.isArray(existingProfile.work_experience)
      ? existingProfile.work_experience
      : [],
    language_skills:
      Array.isArray(existingProfile.language_skills) && existingProfile.language_skills.length > 0
        ? existingProfile.language_skills
        : fallbackProfile.language_skills,
    special_skills:
      existingProfile.special_skills && typeof existingProfile.special_skills === "object"
        ? { ...fallbackProfile.special_skills, ...existingProfile.special_skills }
        : fallbackProfile.special_skills,
    interview_qa: Array.isArray(existingProfile.interview_qa) ? existingProfile.interview_qa : [],
  };
}

// ============================================================================
// 1. AUTHENTICATION ACTIONS (/portal/login & /portal/register)
// ============================================================================

export async function portalLogin(formData: FormData): Promise<{ error?: string }> {
  const email = String(formData.get("email") || "").trim();
  const password = String(formData.get("password") || "");

  if (!email || !password) {
    return { error: "Vui lòng nhập đầy đủ Email và Mật khẩu." };
  }

  const { errorCode } = await signInWithPassword(email, password);
  if (errorCode === "invalid_credentials") {
    return { error: "Email hoặc mật khẩu không chính xác." };
  }
  if (errorCode === "email_not_confirmed") {
    return { error: "Email chưa được xác nhận. Vui lòng kiểm tra hộp thư của bạn." };
  }
  if (errorCode) {
    return { error: "Hệ thống đăng nhập tạm thời bận. Vui lòng thử lại sau." };
  }

  revalidatePath("/portal", "layout");
  redirect("/portal");
}

export async function portalRegister(
  formData: FormData
): Promise<{ error?: string; requiresConfirmation?: boolean }> {
  const fullName = String(formData.get("full_name") || "").trim();
  const email = String(formData.get("email") || "").trim();
  const phone = String(formData.get("phone") || "").trim();
  const password = String(formData.get("password") || "");
  const rawTrack = String(formData.get("program_track") || "azubi");
  const programTrack: ProgramTrack = ["azubi", "skilled", "studium", "seasonal"].includes(rawTrack)
    ? (rawTrack as ProgramTrack)
    : "azubi";
  const inviteCode = String(formData.get("invite_code") || "").trim();

  if (fullName.length < 2) {
    return { error: "Vui lòng nhập Họ và Tên đầy đủ (trùng với Hộ chiếu)." };
  }
  if (!email.includes("@")) {
    return { error: "Vui lòng nhập địa chỉ Email hợp lệ." };
  }
  if (password.length < 8) {
    return { error: "Mật khẩu phải có ít nhất 8 ký tự." };
  }

  const res = await signUpWithPassword({
    email,
    password,
    accountType: "student",
    nextPath: "/portal",
    userMetadata: {
      full_name: fullName,
      phone,
      program_track: programTrack,
      pending_invite_code: inviteCode || undefined,
    },
  });

  if (res.error) {
    return {
      error:
        res.error === "email_already_registered"
          ? "Địa chỉ Email này đã được đăng ký."
          : "Không thể tạo tài khoản lúc này. Vui lòng thử lại.",
    };
  }

  if (!res.requiresConfirmation && res.user) {
    const profile = await ensureStudentProfile({
      userId: res.user.id,
      fullName,
      email,
      phone,
      programTrack,
    });
    const fallback = buildDefaultProfile(res.user);
    await updateStudentProfileRecord({
      profileId: profile.id,
      ownerUserId: res.user.id,
      isAdmin: false,
      patch: {
        language_skills: fallback.language_skills,
        special_skills: fallback.special_skills,
      },
    });
    if (inviteCode) {
      await redeemStudentInviteCodeDb(res.user.id, inviteCode, false);
    }
    revalidatePath("/portal", "layout");
    redirect("/portal");
  }

  return { requiresConfirmation: true };
}

export async function portalSignOut(): Promise<void> {
  await destroyCurrentSession();
  revalidatePath("/portal", "layout");
  redirect("/portal/login");
}

// ============================================================================
// 2. FETCH / INITIALIZE STUDENT PORTAL DATA BUNDLE
// ============================================================================

export async function getOrCreateStudentPortalBundle(): Promise<{
  profile: StudentProfile;
  documents: StudentDocument[];
  letters: StudentMotivationLetter[];
  isAdmin: boolean;
  dbError?: string | null;
}> {
  const user = await getSessionUser();
  if (!user || user.is_anonymous) {
    redirect("/portal/login");
  }

  const isAdmin = isAdminUser(user);
  const fallbackProfile = buildDefaultProfile(user);

  try {
    let existing = await getStudentProfileByUserId(user.id);
    if (!existing) {
      const created = await ensureStudentProfile({
        userId: user.id,
        fullName: fallbackProfile.full_name,
        email: fallbackProfile.email,
        phone: fallbackProfile.phone,
        programTrack: fallbackProfile.program_track,
      });
      existing =
        (await updateStudentProfileRecord({
          profileId: created.id,
          ownerUserId: user.id,
          isAdmin: false,
          patch: {
            language_skills: fallbackProfile.language_skills,
            special_skills: fallbackProfile.special_skills,
          },
        })) || created;

      const pendingCode =
        typeof user.user_metadata?.pending_invite_code === "string"
          ? user.user_metadata.pending_invite_code.trim()
          : "";
      if (pendingCode) {
        const redeemed = await redeemStudentInviteCodeDb(user.id, pendingCode, false);
        if (redeemed.success) {
          existing = (await getStudentProfileByUserId(user.id)) || existing;
        }
      }
    }

    const profile = normalizeProfileRow(existing, fallbackProfile);
    if (isAdmin) profile.ai_enabled = true;

    const [rawDocs, letters] = await Promise.all([
      listStudentDocumentsByProfile(profile.id),
      listStudentLettersByProfile(profile.id),
    ]);

    const [hydratedProfile, hydratedDocs] = await Promise.all([
      hydrateProfileVideoSignedUrl(profile),
      hydrateDocumentsWithSignedUrls(rawDocs),
    ]);

    return {
      profile: hydratedProfile,
      documents: hydratedDocs,
      letters,
      isAdmin,
      dbError: null,
    };
  } catch (err) {
    console.error("[Portal] Failed to load or initialize student portal bundle:", err);
    return {
      profile: { ...fallbackProfile, ai_enabled: isAdmin },
      documents: [],
      letters: [],
      isAdmin,
      dbError:
        "Không thể kết nối dữ liệu hồ sơ học viên lúc này. Vui lòng tải lại trang trước khi lưu thay đổi.",
    };
  }
}

// ============================================================================
// 3. INVITE CODE REDEMPTION
// ============================================================================

export async function redeemStudentInviteCode(code: string): Promise<{
  success: boolean;
  error: string | null;
  profile?: StudentProfile;
}> {
  try {
    const user = await getSessionUser();
    if (!user || user.is_anonymous) {
      return { success: false, error: "Vui lòng đăng nhập lại." };
    }

    const result = await redeemStudentInviteCodeDb(user.id, code.trim(), user.is_anonymous);
    if (!result.success) {
      return {
        success: false,
        error: result.error || "Mã học viên không hợp lệ hoặc đã hết lượt.",
      };
    }

    const persisted = await getStudentProfileByUserId(user.id);
    if (!persisted?.ai_enabled) {
      return {
        success: false,
        error: "Mã hợp lệ nhưng chưa thể bật quyền AI trên hồ sơ. Vui lòng liên hệ Admin DMF.",
      };
    }

    const hydrated = await hydrateProfileVideoSignedUrl(
      normalizeProfileRow(persisted, buildDefaultProfile(user))
    );

    revalidatePath("/portal");
    revalidatePath("/admin/candidates");
    return { success: true, error: null, profile: hydrated };
  } catch {
    return { success: false, error: "Đã xảy ra lỗi khi kiểm tra mã học viên." };
  }
}

// ============================================================================
// 4. SAVE PROFILE & CV DATA + SUBMIT FOR ADMIN REVIEW
// ============================================================================

export async function saveStudentProfile(
  input: unknown,
  submitForReview = false
): Promise<{ success: boolean; error: string | null; profile?: StudentProfile }> {
  try {
    const user = await getSessionUser();
    if (!user || user.is_anonymous) {
      return { success: false, error: "Phiên đăng nhập đã hết hạn." };
    }

    const parsed = studentProfileUpdateSchema.safeParse(input);
    if (!parsed.success) {
      return {
        success: false,
        error: parsed.error.issues[0]?.message || "Vui lòng kiểm tra lại thông tin nhập.",
      };
    }

    const existing = await ensureStudentProfile({
      userId: user.id,
      email: user.email,
    });
    const d = parsed.data;
    const normalizedVideo = normalizeStoredVideoReference(d.video_url, user.id);

    const updated = await updateStudentProfileRecord({
      profileId: existing.id,
      ownerUserId: user.id,
      isAdmin: isAdminUser(user),
      patch: {
        program_track: d.program_track,
        full_name: d.full_name,
        given_name: d.given_name,
        family_name: d.family_name,
        phone: d.phone,
        date_of_birth: d.date_of_birth || null,
        place_of_birth: d.place_of_birth,
        nationality: d.nationality,
        marital_status: d.marital_status,
        passport_number: d.passport_number,
        passport_expiry: d.passport_expiry || null,
        address_street: d.address_street,
        address_city: d.address_city,
        address_country: d.address_country,
        avatar_url: d.avatar_url || null,
        target_profession: d.target_profession,
        experience_years: d.experience_years,
        german_level: d.german_level,
        education_history: d.education_history,
        work_experience: d.work_experience,
        language_skills: d.language_skills,
        special_skills: d.special_skills,
        video_url: normalizedVideo,
        interview_script_de: d.interview_script_de,
        ...(submitForReview ? { sync_status: "submitted" } : {}),
      },
    });

    if (!updated) {
      return { success: false, error: "Không thể lưu hồ sơ. Vui lòng thử lại." };
    }

    const hydrated = await hydrateProfileVideoSignedUrl(
      normalizeProfileRow(updated, buildDefaultProfile(user))
    );

    if (submitForReview) {
      await notifyAdminStudentDossierSubmitted(hydrated).catch(() => null);
    }

    revalidatePath("/portal");
    revalidatePath("/admin/candidates");
    return { success: true, error: null, profile: hydrated };
  } catch {
    return { success: false, error: "Đã xảy ra lỗi khi lưu hồ sơ." };
  }
}

async function notifyAdminStudentDossierSubmitted(profile: StudentProfile): Promise<void> {
  if (!isNotificationDeliveryEnabled()) return;

  const title = `Hồ sơ Học viên mới chờ duyệt: ${profile.full_name || profile.email}`;
  const adminUrl = `${SITE_URL}/admin/candidates`;

  const telegram = telegramConfig();
  if (telegram) {
    await fetch(`https://api.telegram.org/bot${telegram.token}/sendMessage`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      signal: AbortSignal.timeout(8000),
      body: JSON.stringify({
        chat_id: telegram.chatId,
        text: `${title}\nDiện: ${profile.program_track.toUpperCase()} • Tiếng Đức: ${profile.german_level}\nNghề mục tiêu: ${profile.target_profession || "Chưa điền"}\nKiểm duyệt tại: ${adminUrl}`,
      }),
    }).catch(() => null);
  }

  const transporter = getMailTransporter();
  const from = mailSender();
  const recipient = teamRecipient();

  if (transporter && from && recipient) {
    const html = `
      <h2>${escapeHtml(title)}</h2>
      <p><strong>Họ và tên:</strong> ${escapeHtml(profile.full_name || "–")}</p>
      <p><strong>Email:</strong> ${escapeHtml(profile.email || "–")}</p>
      <p><strong>Điện thoại:</strong> ${escapeHtml(profile.phone || "–")}</p>
      <p><strong>Diện hồ sơ:</strong> ${escapeHtml(profile.program_track.toUpperCase())} · <strong>Tiếng Đức:</strong> ${escapeHtml(profile.german_level)}</p>
      <p><strong>Nghề mục tiêu:</strong> ${escapeHtml(profile.target_profession || "–")}</p>
      <p><a href="${adminUrl}">Mở trang Kiểm duyệt Hồ sơ Học viên (/admin/candidates)</a></p>
    `;
    await transporter
      .sendMail({
        from: { name: "DMF Bewerberportal", address: from },
        to: { address: recipient, name: "DMF Admin" },
        subject: title,
        html,
      })
      .catch(() => console.error("[Notifications] portal email failed"));
  }
}

// ============================================================================
// 5. AI ACTIONS FOR CV, MOTIVATION LETTER & INTERVIEW PREP
// ============================================================================

export async function runAiCvStandardization(): Promise<{
  success: boolean;
  error: string | null;
  profile?: StudentProfile;
}> {
  try {
    const { profile, isAdmin, dbError } = await getOrCreateStudentPortalBundle();
    if (dbError) return { success: false, error: dbError };
    if (!profile.ai_enabled && !isAdmin) {
      return {
        success: false,
        error: "Vui lòng nhập Mã Học Viên DMF hoặc chờ Admin mở khoá tính năng AI.",
      };
    }

    const rate = await checkRateLimit(`portal-ai:${profile.user_id}`, RATE_LIMITS.CHAT);
    if (!rate.success) {
      return {
        success: false,
        error: "Bạn đang sử dụng AI quá nhanh. Vui lòng đợi 1 phút rồi thử lại.",
      };
    }

    const standardized = await translateAndStandardizeCVEntries({
      targetProfession: profile.target_profession,
      programTrack: profile.program_track,
      germanLevel: profile.german_level,
      education: profile.education_history,
      work: profile.work_experience,
    });

    const updated = await updateStudentProfileRecord({
      profileId: profile.id,
      ownerUserId: profile.user_id,
      isAdmin,
      patch: {
        education_history: standardized.education,
        work_experience: standardized.work,
      },
    });
    if (!updated) {
      return { success: false, error: "Không thể lưu dữ liệu CV đã chuẩn hoá." };
    }

    const hydrated = await hydrateProfileVideoSignedUrl(updated);
    revalidatePath("/portal");
    return { success: true, error: null, profile: hydrated };
  } catch {
    return { success: false, error: "Đã xảy ra lỗi khi chuẩn hoá CV bằng AI." };
  }
}

export async function generateAndSaveMotivationLetter(input: unknown): Promise<{
  success: boolean;
  error: string | null;
  letter?: StudentMotivationLetter;
}> {
  try {
    const { profile, isAdmin, dbError } = await getOrCreateStudentPortalBundle();
    if (dbError) return { success: false, error: dbError };
    if (!profile.ai_enabled && !isAdmin) {
      return {
        success: false,
        error:
          "Tính năng AI viết Motivationsschreiben chuẩn DIN 5008 yêu cầu mở khoá Mã Học Viên DMF.",
      };
    }

    const rate = await checkRateLimit(`portal-ai:${profile.user_id}`, RATE_LIMITS.CHAT);
    if (!rate.success) {
      return {
        success: false,
        error: "Bạn đang sử dụng AI quá nhanh. Vui lòng đợi 1 phút rồi thử lại.",
      };
    }

    const parsed = studentMotivationLetterSchema.safeParse(input);
    if (!parsed.success) {
      return {
        success: false,
        error: parsed.error.issues[0]?.message || "Vui lòng kiểm tra thông tin thư động lực.",
      };
    }

    const d = parsed.data;
    const generated = await generateDin5008MotivationLetter({
      profile,
      targetCompanyName: d.target_company_name,
      targetCity: d.target_city,
      targetContactPerson: d.target_contact_person,
      targetPositionDe: d.target_position_de || profile.target_profession,
      answers: d.prompt_answers,
    });

    const rowPayload = {
      student_profile_id: profile.id,
      user_id: profile.user_id,
      title: d.title,
      is_primary: d.is_primary,
      target_company_name: d.target_company_name,
      target_company_address: d.target_company_address,
      target_city: d.target_city,
      target_contact_person: d.target_contact_person,
      target_position_de: d.target_position_de || profile.target_profession,
      prompt_answers: d.prompt_answers,
      subject_de: generated.subject_de,
      salutation_de: generated.salutation_de,
      body_de: generated.body_de,
      closing_de: generated.closing_de,
    };

    const saved = d.id
      ? await updateStudentMotivationLetter(d.id, profile.user_id, isAdmin, rowPayload)
      : await createStudentMotivationLetter(rowPayload);
    if (!saved) {
      return { success: false, error: "Không thể lưu Motivationsschreiben." };
    }

    revalidatePath("/portal");
    return { success: true, error: null, letter: saved };
  } catch {
    return { success: false, error: "Đã xảy ra lỗi khi tạo Motivationsschreiben." };
  }
}

export async function saveMotivationLetterManual(input: unknown): Promise<{
  success: boolean;
  error: string | null;
  letter?: StudentMotivationLetter;
}> {
  try {
    const { profile, isAdmin, dbError } = await getOrCreateStudentPortalBundle();
    if (dbError) return { success: false, error: dbError };
    const parsed = studentMotivationLetterSchema.safeParse(input);
    if (!parsed.success) {
      return {
        success: false,
        error: parsed.error.issues[0]?.message || "Vui lòng kiểm tra nội dung thư.",
      };
    }

    const d = parsed.data;
    const rowPayload = {
      student_profile_id: profile.id,
      user_id: profile.user_id,
      title: d.title,
      is_primary: d.is_primary,
      target_company_name: d.target_company_name,
      target_company_address: d.target_company_address,
      target_city: d.target_city,
      target_contact_person: d.target_contact_person,
      target_position_de: d.target_position_de,
      prompt_answers: d.prompt_answers,
      subject_de: d.subject_de,
      salutation_de: d.salutation_de,
      body_de: d.body_de,
      closing_de: d.closing_de,
    };

    const saved = d.id
      ? await updateStudentMotivationLetter(d.id, profile.user_id, isAdmin, rowPayload)
      : await createStudentMotivationLetter(rowPayload);
    if (!saved) {
      return { success: false, error: "Không thể lưu bản chỉnh sửa." };
    }

    revalidatePath("/portal");
    return { success: true, error: null, letter: saved };
  } catch {
    return { success: false, error: "Đã xảy ra lỗi khi lưu Motivationsschreiben." };
  }
}

export async function deleteMotivationLetter(
  id: string
): Promise<{ success: boolean; error: string | null }> {
  try {
    const { profile, isAdmin, dbError } = await getOrCreateStudentPortalBundle();
    if (dbError) return { success: false, error: dbError };
    const ok = await deleteStudentMotivationLetter(id, profile.user_id, isAdmin);
    if (!ok) return { success: false, error: "Không thể xoá phiên bản thư này." };
    revalidatePath("/portal");
    return { success: true, error: null };
  } catch {
    return { success: false, error: "Đã xảy ra lỗi khi xoá Motivationsschreiben." };
  }
}

export async function generateAiInterviewKitAction(): Promise<{
  success: boolean;
  error: string | null;
  profile?: StudentProfile;
}> {
  try {
    const { profile, isAdmin, dbError } = await getOrCreateStudentPortalBundle();
    if (dbError) return { success: false, error: dbError };
    if (!profile.ai_enabled && !isAdmin) {
      return {
        success: false,
        error:
          "Vui lòng mở khoá Mã Học Viên DMF để tạo Kịch bản Teleprompter & Bộ câu hỏi phỏng vấn AI.",
      };
    }

    const rate = await checkRateLimit(`portal-ai:${profile.user_id}`, RATE_LIMITS.CHAT);
    if (!rate.success) {
      return {
        success: false,
        error: "Bạn đang sử dụng AI quá nhanh. Vui lòng đợi 1 phút rồi thử lại.",
      };
    }

    const kit = await generateInterviewPrepKit(profile);
    const updated = await updateStudentProfileRecord({
      profileId: profile.id,
      ownerUserId: profile.user_id,
      isAdmin,
      patch: {
        interview_script_de: kit.scriptDe,
        interview_qa: kit.qaList,
      },
    });
    if (!updated) {
      return { success: false, error: "Không thể lưu kịch bản phỏng vấn." };
    }

    const hydrated = await hydrateProfileVideoSignedUrl(updated);
    revalidatePath("/portal");
    return { success: true, error: null, profile: hydrated };
  } catch {
    return { success: false, error: "Đã xảy ra lỗi khi tạo kịch bản phỏng vấn AI." };
  }
}

// ============================================================================
// 6. PRIVATE SIGNED R2 UPLOADS & DOCUMENT OCR CHECK
// ============================================================================

export async function createStudentSignedUploadAction(input: {
  kind: "document" | "video";
  docType?: DocumentTypeKey;
  variant?: DocumentVariant;
  fileName: string;
  mimeType: string;
  fileSize: number;
}): Promise<{
  success: boolean;
  error: string | null;
  storagePath?: string;
  signedUrl?: string;
  token?: string;
}> {
  try {
    const user = await getSessionUser();
    if (!user || user.is_anonymous) {
      return { success: false, error: "Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại." };
    }

    if (!Number.isFinite(input.fileSize) || input.fileSize <= 0) {
      return { success: false, error: "Tệp tải lên không hợp lệ hoặc rỗng." };
    }

    let storagePath: string;
    let normalizedMime: string;
    let maxBytes: number;

    if (input.kind === "document") {
      if (!input.docType || !VALID_DOC_TYPES.has(input.docType)) {
        return { success: false, error: "Loại giấy tờ không hợp lệ." };
      }
      normalizedMime = input.mimeType.split(";")[0]?.trim() || "";
      if (
        !ALLOWED_DOC_MIME_TYPES.includes(normalizedMime as (typeof ALLOWED_DOC_MIME_TYPES)[number])
      ) {
        return { success: false, error: "Chỉ chấp nhận định dạng PDF, JPG, PNG hoặc WebP." };
      }
      if (input.fileSize > MAX_DOC_BYTES) {
        return { success: false, error: "Dung lượng tài liệu tối đa là 10MB." };
      }
      const variant: DocumentVariant =
        input.variant === "certified_translation" ? "certified_translation" : "original";
      const safeName = sanitizeStorageFileName(input.fileName, "pdf");
      storagePath = `portal/${user.id}/${input.docType}-${variant}-${Date.now()}-${safeName}`;
      maxBytes = MAX_DOC_BYTES;
    } else {
      normalizedMime = input.mimeType.split(";")[0]?.trim() || "video/webm";
      if (
        !ALLOWED_VIDEO_MIME_TYPES.includes(
          normalizedMime as (typeof ALLOWED_VIDEO_MIME_TYPES)[number]
        )
      ) {
        return { success: false, error: "Chỉ hỗ trợ định dạng video WebM hoặc MP4." };
      }
      if (input.fileSize > MAX_VIDEO_BYTES) {
        return {
          success: false,
          error: "Dung lượng video vượt quá 50MB. Vui lòng quay trong khoảng 60–90 giây.",
        };
      }
      const ext = normalizedMime.includes("mp4") ? "mp4" : "webm";
      storagePath = `portal/${user.id}/selbstvorstellung-${Date.now()}.${ext}`;
      maxBytes = MAX_VIDEO_BYTES;
    }

    const signedUrl = await createSignedUploadUrl({
      userId: user.id,
      storagePath,
      mimeType: normalizedMime,
      maxBytes,
    });

    return {
      success: true,
      error: null,
      storagePath,
      signedUrl,
    };
  } catch {
    return {
      success: false,
      error: "Đã xảy ra lỗi khi khởi tạo phiên tải tệp bảo mật.",
    };
  }
}

export async function finalizeStudentDocumentUploadAction(input: {
  docType: DocumentTypeKey;
  variant: DocumentVariant;
  fileName: string;
  storagePath: string;
  fileSize: number;
  mimeType: string;
}): Promise<{
  success: boolean;
  error: string | null;
  document?: StudentDocument;
}> {
  try {
    const { profile, isAdmin, dbError } = await getOrCreateStudentPortalBundle();
    if (dbError) return { success: false, error: dbError };

    if (!VALID_DOC_TYPES.has(input.docType)) {
      return { success: false, error: "Loại giấy tờ không hợp lệ." };
    }
    if (
      !ALLOWED_DOC_MIME_TYPES.includes(input.mimeType as (typeof ALLOWED_DOC_MIME_TYPES)[number])
    ) {
      return { success: false, error: "Định dạng file không được hỗ trợ." };
    }
    if (!Number.isFinite(input.fileSize) || input.fileSize <= 0 || input.fileSize > MAX_DOC_BYTES) {
      return { success: false, error: "Dung lượng file không hợp lệ (tối đa 10MB)." };
    }

    const expectedPrefix = `portal/${profile.user_id}/`;
    if (
      !isValidPortalStoragePath(input.storagePath) ||
      !input.storagePath.startsWith(expectedPrefix)
    ) {
      return { success: false, error: "Đường dẫn lưu trữ tài liệu không hợp lệ." };
    }

    const exists = await headPrivateObject(input.storagePath);
    if (!exists) {
      return {
        success: false,
        error: "Tệp chưa được lưu hoàn tất trên Storage. Vui lòng tải lên lại.",
      };
    }

    let fileBytes: Uint8Array | undefined;
    const hasGeminiKey =
      !workersAIEnabled() &&
      Boolean(process.env.GEMINI_API_KEY || process.env.GOOGLE_GENERATIVE_AI_API_KEY);
    if ((profile.ai_enabled || isAdmin) && hasGeminiKey && input.fileSize <= 8 * 1024 * 1024) {
      fileBytes = (await getPrivateObjectBytes(input.storagePath)) || undefined;
    }

    const ocrResult =
      profile.ai_enabled || isAdmin
        ? await inspectStudentDocument({
            profile,
            docType: input.docType,
            variant: input.variant,
            fileName: input.fileName,
            fileSize: input.fileSize,
            mimeType: input.mimeType,
            fileBytes,
          })
        : null;

    const savedDoc = await upsertStudentDocument({
      student_profile_id: profile.id,
      user_id: profile.user_id,
      doc_type: input.docType,
      variant: input.variant,
      file_name: input.fileName,
      file_path: input.storagePath,
      file_size: input.fileSize,
      mime_type: input.mimeType,
      ocr_data: ocrResult,
      ocr_checked_at: ocrResult ? new Date().toISOString() : null,
    });

    const signedReadUrl = await createSignedReadUrl(input.storagePath);

    revalidatePath("/portal");
    revalidatePath("/admin/candidates");
    return {
      success: true,
      error: null,
      document: { ...savedDoc, file_url: signedReadUrl },
    };
  } catch {
    return { success: false, error: "Đã xảy ra lỗi khi xác nhận tài liệu tải lên." };
  }
}

export async function uploadStudentDocumentAction(formData: FormData): Promise<{
  success: boolean;
  error: string | null;
  document?: StudentDocument;
}> {
  try {
    const { profile, isAdmin, dbError } = await getOrCreateStudentPortalBundle();
    if (dbError) return { success: false, error: dbError };

    const file = formData.get("file") as File | null;
    const docType = String(formData.get("doc_type") || "") as DocumentTypeKey;
    const variant: DocumentVariant =
      formData.get("variant") === "certified_translation" ? "certified_translation" : "original";

    if (!file || !docType || !VALID_DOC_TYPES.has(docType)) {
      return { success: false, error: "Vui lòng chọn file PDF hoặc ảnh chụp rõ nét." };
    }
    if (!ALLOWED_DOC_MIME_TYPES.includes(file.type as (typeof ALLOWED_DOC_MIME_TYPES)[number])) {
      return { success: false, error: "Chỉ chấp nhận định dạng PDF, JPG, PNG hoặc WebP." };
    }
    if (file.size <= 0 || file.size > MAX_DOC_BYTES) {
      return { success: false, error: "Dung lượng file tối đa là 10MB." };
    }

    const safeName = sanitizeStorageFileName(file.name, "pdf");
    const storagePath = `portal/${profile.user_id}/${docType}-${variant}-${Date.now()}-${safeName}`;
    const rawBuffer = await file.arrayBuffer();
    const ok = await putPrivateObject(storagePath, rawBuffer, file.type);
    if (!ok) {
      return {
        success: false,
        error: "Không thể lưu tệp lên hệ thống Storage bảo mật. Vui lòng thử lại.",
      };
    }

    const fileBytes =
      (profile.ai_enabled || isAdmin) && file.size <= 8 * 1024 * 1024
        ? new Uint8Array(rawBuffer)
        : undefined;

    const ocrResult =
      profile.ai_enabled || isAdmin
        ? await inspectStudentDocument({
            profile,
            docType,
            variant,
            fileName: file.name,
            fileSize: file.size,
            mimeType: file.type,
            fileBytes,
          })
        : null;

    const savedDoc = await upsertStudentDocument({
      student_profile_id: profile.id,
      user_id: profile.user_id,
      doc_type: docType,
      variant,
      file_name: file.name,
      file_path: storagePath,
      file_size: file.size,
      mime_type: file.type,
      ocr_data: ocrResult,
      ocr_checked_at: ocrResult ? new Date().toISOString() : null,
    });

    const signedReadUrl = await createSignedReadUrl(storagePath);

    revalidatePath("/portal");
    revalidatePath("/admin/candidates");
    return {
      success: true,
      error: null,
      document: { ...savedDoc, file_url: signedReadUrl },
    };
  } catch {
    return { success: false, error: "Đã xảy ra lỗi khi tải tài liệu lên." };
  }
}

// ============================================================================
// 7. SAVE ELECTRONIC SIGNATURE & DSGVO / §81a VOLLMACHT CONSENT
// ============================================================================

export async function saveStudentLegalSignatures(input: unknown): Promise<{
  success: boolean;
  error: string | null;
  profile?: StudentProfile;
}> {
  const { profile, isAdmin, dbError } = await getOrCreateStudentPortalBundle();
  if (dbError) return { success: false, error: dbError };

  const parsed = legalSignatureSchema.safeParse(input);
  if (!parsed.success) {
    return {
      success: false,
      error: parsed.error.issues[0]?.message || "Vui lòng kiểm tra chữ ký điện tử.",
    };
  }

  const d = parsed.data;
  const nowIso = new Date().toISOString();

  const updated = await updateStudentProfileRecord({
    profileId: profile.id,
    ownerUserId: profile.user_id,
    isAdmin,
    patch: {
      signature_data_url: d.signature_data_url,
      signature_place: d.signature_place,
      signature_updated_at: nowIso,
      dsgvo_consent_accepted: d.dsgvo_consent_accepted,
      dsgvo_consent_signed_at: d.dsgvo_consent_accepted
        ? profile.dsgvo_consent_signed_at || nowIso
        : null,
      vollmacht_accepted: d.vollmacht_accepted,
      vollmacht_signed_at: d.vollmacht_accepted ? profile.vollmacht_signed_at || nowIso : null,
      vollmacht_employer_name: d.vollmacht_employer_name,
    },
  });

  if (!updated) {
    return { success: false, error: "Không thể lưu chữ ký và biên bản đồng ý pháp lý." };
  }

  const hydrated = await hydrateProfileVideoSignedUrl(updated);
  revalidatePath("/portal");
  revalidatePath("/admin/candidates");
  return { success: true, error: null, profile: hydrated };
}

// ============================================================================
// 8. WEBRTC VIDEO RECORDING UPLOAD & AI VOICE INTERVIEW EVALUATION
// ============================================================================

export async function finalizeRecordedIntroVideoAction(input: {
  storagePath: string;
  fileSize: number;
  mimeType: string;
}): Promise<{
  success: boolean;
  error: string | null;
  videoUrl?: string;
  profile?: StudentProfile;
}> {
  try {
    const { profile, isAdmin, dbError } = await getOrCreateStudentPortalBundle();
    if (dbError) return { success: false, error: dbError };

    if (
      !Number.isFinite(input.fileSize) ||
      input.fileSize <= 0 ||
      input.fileSize > MAX_VIDEO_BYTES
    ) {
      return { success: false, error: "Dung lượng video không hợp lệ (tối đa 50MB)." };
    }

    const expectedPrefix = `portal/${profile.user_id}/`;
    if (
      !isValidPortalStoragePath(input.storagePath) ||
      !input.storagePath.startsWith(expectedPrefix)
    ) {
      return { success: false, error: "Đường dẫn video lưu trữ không hợp lệ." };
    }

    const exists = await headPrivateObject(input.storagePath);
    if (!exists) {
      return {
        success: false,
        error: "Video chưa được lưu hoàn tất trên Storage. Vui lòng thử tải lên lại.",
      };
    }

    const canonicalVideoUri = `${STORAGE_URI_PREFIX}${input.storagePath}`;
    const updated = await updateStudentProfileRecord({
      profileId: profile.id,
      ownerUserId: profile.user_id,
      isAdmin,
      patch: { video_url: canonicalVideoUri },
    });
    if (!updated) {
      return { success: false, error: "Đã tải video nhưng không thể cập nhật vào hồ sơ." };
    }

    const hydrated = await hydrateProfileVideoSignedUrl(updated);
    revalidatePath("/portal");
    revalidatePath("/admin/candidates");
    return {
      success: true,
      error: null,
      videoUrl: hydrated.video_url || canonicalVideoUri,
      profile: hydrated,
    };
  } catch {
    return { success: false, error: "Đã xảy ra lỗi khi lưu video giới thiệu." };
  }
}

export async function uploadRecordedIntroVideoAction(formData: FormData): Promise<{
  success: boolean;
  error: string | null;
  videoUrl?: string;
  profile?: StudentProfile;
}> {
  try {
    const { profile, isAdmin, dbError } = await getOrCreateStudentPortalBundle();
    if (dbError) return { success: false, error: dbError };

    const file = formData.get("video") as File | null;
    if (!file) {
      return { success: false, error: "Không tìm thấy dữ liệu video vừa quay." };
    }
    if (file.size <= 0 || file.size > MAX_VIDEO_BYTES) {
      return {
        success: false,
        error: "Dung lượng video vượt quá 50MB. Vui lòng quay trong khoảng 60–90 giây.",
      };
    }

    const ext = file.type.includes("mp4") ? "mp4" : "webm";
    const storagePath = `portal/${profile.user_id}/selbstvorstellung-${Date.now()}.${ext}`;
    const ok = await putPrivateObject(
      storagePath,
      await file.arrayBuffer(),
      file.type || "video/webm"
    );
    if (!ok) {
      return {
        success: false,
        error:
          "Chưa thể tải trực tiếp lên Storage bảo mật. Vui lòng tải file video về máy hoặc dán link YouTube Unlisted.",
      };
    }

    const canonicalVideoUri = `${STORAGE_URI_PREFIX}${storagePath}`;
    const updated = await updateStudentProfileRecord({
      profileId: profile.id,
      ownerUserId: profile.user_id,
      isAdmin,
      patch: { video_url: canonicalVideoUri },
    });
    if (!updated) {
      return { success: false, error: "Đã tải file nhưng không thể cập nhật link vào hồ sơ." };
    }

    const hydrated = await hydrateProfileVideoSignedUrl(updated);
    revalidatePath("/portal");
    revalidatePath("/admin/candidates");
    return {
      success: true,
      error: null,
      videoUrl: hydrated.video_url || canonicalVideoUri,
      profile: hydrated,
    };
  } catch {
    return { success: false, error: "Đã xảy ra lỗi khi lưu video giới thiệu." };
  }
}

export async function evaluateInterviewAnswerAction(input: {
  questionId: string;
  studentAnswerDe: string;
}): Promise<{
  success: boolean;
  error: string | null;
  evaluation?: InterviewAnswerEvaluation;
  profile?: StudentProfile;
}> {
  try {
    const { profile, isAdmin, dbError } = await getOrCreateStudentPortalBundle();
    if (dbError) return { success: false, error: dbError };
    if (!profile.ai_enabled && !isAdmin) {
      return {
        success: false,
        error: "Vui lòng mở khoá Mã Học Viên DMF để sử dụng AI chấm điểm phỏng vấn tiếng Đức.",
      };
    }

    const cleanAnswer = (input.studentAnswerDe || "").trim();
    if (cleanAnswer.length < 3) {
      return {
        success: false,
        error: "Vui lòng bấm Mic nói hoặc nhập câu trả lời bằng tiếng Đức trước khi chấm điểm.",
      };
    }

    const targetItem = profile.interview_qa.find((q) => q.id === input.questionId);
    if (!targetItem) {
      return { success: false, error: "Không tìm thấy câu hỏi phỏng vấn này." };
    }

    const evaluation = await evaluateStudentInterviewAnswer({
      profile,
      questionDe: targetItem.questionDe,
      questionVn: targetItem.questionVn,
      sampleAnswerDe: targetItem.sampleAnswerDe,
      studentAnswerDe: cleanAnswer,
    });

    const updatedQaList = profile.interview_qa.map((q) =>
      q.id === input.questionId ? { ...q, studentAnswerDe: cleanAnswer, evaluation } : q
    );

    const updated = await updateStudentProfileRecord({
      profileId: profile.id,
      ownerUserId: profile.user_id,
      isAdmin,
      patch: { interview_qa: updatedQaList },
    });
    if (!updated) {
      return {
        success: false,
        error: "Đã chấm điểm câu trả lời nhưng không thể lưu kết quả vào hồ sơ.",
      };
    }

    const hydrated = await hydrateProfileVideoSignedUrl(updated);
    revalidatePath("/portal");
    revalidatePath("/admin/candidates");
    return {
      success: true,
      error: null,
      evaluation,
      profile: hydrated,
    };
  } catch {
    return { success: false, error: "Không thể chấm điểm câu trả lời lúc này." };
  }
}
