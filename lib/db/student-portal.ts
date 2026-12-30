import "server-only";
import { newUuid, nowIso, parseJsonField, requireD1, toBool, toIntBool } from "./d1";
import type {
  DocumentVerificationStatus,
  PortalSyncStatus,
  ProgramTrack,
  StudentDocument,
  StudentInviteCode,
  StudentMotivationLetter,
  StudentProfile,
} from "@/lib/portal/types";

const DEFAULT_SPECIAL_SKILLS = {
  drivingLicenseDe: "",
  edvSkillsDe: "",
  professionalSkillsDe: "",
  hobbiesDe: "",
};

function mapProfile(row: Record<string, unknown>): StudentProfile {
  return {
    ...(row as unknown as StudentProfile),
    ai_enabled: toBool(row.ai_enabled),
    dsgvo_consent_accepted: toBool(row.dsgvo_consent_accepted),
    vollmacht_accepted: toBool(row.vollmacht_accepted),
    experience_years: Number(row.experience_years ?? 0),
    education_history: parseJsonField(row.education_history, []),
    work_experience: parseJsonField(row.work_experience, []),
    language_skills: parseJsonField(row.language_skills, []),
    special_skills: parseJsonField(row.special_skills, DEFAULT_SPECIAL_SKILLS),
    interview_qa: parseJsonField(row.interview_qa, []),
  };
}

function mapDocument(row: Record<string, unknown>): StudentDocument {
  return {
    ...(row as unknown as StudentDocument),
    file_size: Number(row.file_size ?? 0),
    ocr_data: parseJsonField(row.ocr_data, null),
  };
}

const DEFAULT_PROMPT_ANSWERS = {
  whyProfessionVn: "",
  practicalExperienceVn: "",
  whyGermanyAndCompanyVn: "",
  personalStrengthsVn: "",
  futurePlanVn: "",
  earliestStartDateDe: "",
};

function mapLetter(row: Record<string, unknown>): StudentMotivationLetter {
  return {
    ...(row as unknown as StudentMotivationLetter),
    is_primary: toBool(row.is_primary),
    prompt_answers: parseJsonField(row.prompt_answers, DEFAULT_PROMPT_ANSWERS),
  };
}

function mapInviteCode(row: Record<string, unknown>): StudentInviteCode {
  return {
    ...(row as unknown as StudentInviteCode),
    max_uses: Number(row.max_uses ?? 1),
    used_count: Number(row.used_count ?? 0),
    is_active: toBool(row.is_active),
  };
}

const JSON_PROFILE_KEYS = new Set([
  "education_history",
  "work_experience",
  "language_skills",
  "special_skills",
  "interview_qa",
]);

const BOOL_PROFILE_KEYS = new Set(["ai_enabled", "dsgvo_consent_accepted", "vollmacht_accepted"]);

const ADMIN_ONLY_PROFILE_KEYS = new Set([
  "user_id",
  "ai_enabled",
  "invite_code_used",
  "candidate_id",
  "last_synced_at",
  "last_synced_by",
  "admin_feedback",
]);

export async function getStudentProfileByUserId(userId: string): Promise<StudentProfile | null> {
  const db = requireD1();
  const row = await db
    .prepare("SELECT * FROM student_profiles WHERE user_id = ? LIMIT 1")
    .bind(userId)
    .first<Record<string, unknown>>();
  return row ? mapProfile(row) : null;
}

export async function getStudentProfileById(profileId: string): Promise<StudentProfile | null> {
  const db = requireD1();
  const row = await db
    .prepare("SELECT * FROM student_profiles WHERE id = ? LIMIT 1")
    .bind(profileId)
    .first<Record<string, unknown>>();
  return row ? mapProfile(row) : null;
}

export async function ensureStudentProfile(params: {
  userId: string;
  fullName?: string;
  email?: string;
  phone?: string;
  programTrack?: ProgramTrack;
}): Promise<StudentProfile> {
  const db = requireD1();
  const existing = await getStudentProfileByUserId(params.userId);
  if (existing) return existing;

  const id = newUuid();
  const ts = nowIso();
  await db
    .prepare(
      `INSERT OR IGNORE INTO student_profiles (
        id, user_id, program_track, ai_enabled, full_name, email, phone, sync_status, created_at, updated_at
      ) VALUES (?, ?, ?, 0, ?, ?, ?, 'draft', ?, ?)`
    )
    .bind(
      id,
      params.userId,
      params.programTrack ?? "azubi",
      params.fullName ?? "",
      params.email ?? "",
      params.phone ?? "",
      ts,
      ts
    )
    .run();

  const created = await getStudentProfileByUserId(params.userId);
  if (!created) throw new Error("Failed to initialize student profile");
  return created;
}

export async function updateStudentProfileRecord(params: {
  profileId: string;
  patch: Record<string, unknown>;
  isAdmin: boolean;
  ownerUserId?: string;
}): Promise<StudentProfile | null> {
  const db = requireD1();
  const existing = await getStudentProfileById(params.profileId);
  if (!existing) return null;
  if (!params.isAdmin && (!params.ownerUserId || existing.user_id !== params.ownerUserId)) {
    return null;
  }

  const ALLOWED_COLS = new Set([
    "candidate_id",
    "program_track",
    "ai_enabled",
    "invite_code_used",
    "full_name",
    "given_name",
    "family_name",
    "email",
    "phone",
    "date_of_birth",
    "place_of_birth",
    "nationality",
    "marital_status",
    "passport_number",
    "passport_expiry",
    "address_street",
    "address_city",
    "address_country",
    "avatar_url",
    "target_profession",
    "experience_years",
    "german_level",
    "education_history",
    "work_experience",
    "language_skills",
    "special_skills",
    "video_url",
    "interview_script_de",
    "interview_qa",
    "signature_data_url",
    "signature_place",
    "signature_updated_at",
    "dsgvo_consent_accepted",
    "dsgvo_consent_signed_at",
    "vollmacht_accepted",
    "vollmacht_signed_at",
    "vollmacht_employer_name",
    "sync_status",
    "admin_feedback",
    "last_synced_at",
    "last_synced_by",
  ]);

  const setClauses: string[] = ["updated_at = ?"];
  const bindings: unknown[] = [nowIso()];

  for (const [key, raw] of Object.entries(params.patch)) {
    if (!ALLOWED_COLS.has(key)) continue;
    // Replicate dmf_guard_student_profile trigger: non-admins cannot forge privileged columns.
    if (!params.isAdmin && ADMIN_ONLY_PROFILE_KEYS.has(key)) continue;
    if (!params.isAdmin && key === "sync_status" && raw !== "draft" && raw !== "submitted") {
      continue;
    }

    let dbVal: unknown = raw === undefined ? null : raw;
    if (BOOL_PROFILE_KEYS.has(key)) dbVal = toIntBool(raw);
    else if (JSON_PROFILE_KEYS.has(key))
      dbVal = JSON.stringify(raw ?? (key === "special_skills" ? {} : []));

    setClauses.push(`${key} = ?`);
    bindings.push(dbVal);
  }

  bindings.push(params.profileId);
  const row = await db
    .prepare(`UPDATE student_profiles SET ${setClauses.join(", ")} WHERE id = ? RETURNING *`)
    .bind(...bindings)
    .first<Record<string, unknown>>();
  return row ? mapProfile(row) : null;
}

export async function listAllStudentProfiles(): Promise<StudentProfile[]> {
  const db = requireD1();
  const { results } = await db
    .prepare("SELECT * FROM student_profiles ORDER BY updated_at DESC")
    .all<Record<string, unknown>>();
  return (results ?? []).map(mapProfile);
}

// ============================================================================
// INVITE CODE REDEMPTION (Atomic cap enforcement)
// ============================================================================

export async function redeemStudentInviteCode(
  userId: string,
  rawCode: string,
  isAnonymous = false
): Promise<{ success: boolean; code?: string; already_unlocked?: boolean; error?: string }> {
  if (!userId || isAnonymous) {
    return { success: false, error: "Authentication required" };
  }
  const cleanCode = (rawCode || "").trim().toUpperCase();
  if (cleanCode.length < 4 || cleanCode.length > 40) {
    return { success: false, error: "Mã học viên không hợp lệ." };
  }

  const db = requireD1();
  const profile = await ensureStudentProfile({ userId });
  if (profile.ai_enabled) {
    return {
      success: true,
      code: profile.invite_code_used || cleanCode,
      already_unlocked: true,
    };
  }

  const now = nowIso();
  // D1 executes both statements in the same transaction. A repeated request
  // cannot spend another seat after this student's profile has been unlocked.
  const [claim] = await db.batch<{ code: string }>([
    db
      .prepare(
        `UPDATE student_invite_codes SET used_count = used_count + 1, updated_at = ?
      WHERE code = ? AND is_active = 1 AND (expires_at IS NULL OR expires_at > ?)
      AND used_count < max_uses
      AND EXISTS (SELECT 1 FROM student_profiles WHERE user_id = ? AND ai_enabled = 0)
      RETURNING code`
      )
      .bind(now, cleanCode, now, userId),
    db
      .prepare(
        `UPDATE student_profiles SET ai_enabled = 1, invite_code_used = ?,
      program_track = COALESCE((SELECT program_track FROM student_invite_codes WHERE code = ?), program_track),
      updated_at = ? WHERE user_id = ? AND ai_enabled = 0 AND changes() = 1`
      )
      .bind(cleanCode, cleanCode, now, userId),
  ]);
  if (!claim.results?.length)
    return { success: false, error: "Mã học viên không tồn tại, đã hết lượt hoặc hết hạn." };
  return { success: true, code: cleanCode };
}

export async function listStudentInviteCodes(): Promise<StudentInviteCode[]> {
  const db = requireD1();
  const { results } = await db
    .prepare("SELECT * FROM student_invite_codes ORDER BY created_at DESC")
    .all<Record<string, unknown>>();
  return (results ?? []).map(mapInviteCode);
}

export async function createStudentInviteCode(input: {
  code: string;
  description: string | null;
  program_track: ProgramTrack | null;
  max_uses: number;
  created_by: string;
}): Promise<StudentInviteCode> {
  const db = requireD1();
  const ts = nowIso();
  const id = newUuid();
  const row = await db
    .prepare(
      `INSERT INTO student_invite_codes (
        id, code, description, program_track, max_uses, used_count, is_active, created_by, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, 0, 1, ?, ?, ?)
      RETURNING *`
    )
    .bind(
      id,
      input.code.trim().toUpperCase(),
      input.description,
      input.program_track,
      Math.max(1, input.max_uses),
      input.created_by,
      ts,
      ts
    )
    .first<Record<string, unknown>>();
  if (!row) throw new Error("Failed to create invite code");
  return mapInviteCode(row);
}

// ============================================================================
// STUDENT DOCUMENTS
// ============================================================================

export async function listStudentDocumentsByProfile(profileId: string): Promise<StudentDocument[]> {
  const db = requireD1();
  const { results } = await db
    .prepare(
      "SELECT * FROM student_documents WHERE student_profile_id = ? ORDER BY created_at DESC"
    )
    .bind(profileId)
    .all<Record<string, unknown>>();
  return (results ?? []).map(mapDocument);
}

export async function listAllStudentDocuments(): Promise<StudentDocument[]> {
  const db = requireD1();
  const { results } = await db
    .prepare("SELECT * FROM student_documents ORDER BY created_at DESC")
    .all<Record<string, unknown>>();
  return (results ?? []).map(mapDocument);
}

export async function upsertStudentDocument(input: {
  student_profile_id: string;
  user_id: string;
  doc_type: string;
  variant: string;
  file_name: string;
  file_path: string;
  file_size: number;
  mime_type: string;
  ocr_data: unknown | null;
  ocr_checked_at: string | null;
}): Promise<StudentDocument> {
  const db = requireD1();
  const ts = nowIso();
  const row = await db
    .prepare(
      `INSERT INTO student_documents (
        id, student_profile_id, user_id, doc_type, variant, file_name, file_path,
        file_url, file_size, mime_type, ocr_data, ocr_checked_at, status, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, 'pending', ?, ?)
      ON CONFLICT(student_profile_id, doc_type, variant) DO UPDATE SET
        file_name = excluded.file_name,
        file_path = excluded.file_path,
        file_url = NULL,
        file_size = excluded.file_size,
        mime_type = excluded.mime_type,
        ocr_data = excluded.ocr_data,
        ocr_checked_at = excluded.ocr_checked_at,
        status = 'pending',
        updated_at = excluded.updated_at
      RETURNING *`
    )
    .bind(
      newUuid(),
      input.student_profile_id,
      input.user_id,
      input.doc_type,
      input.variant,
      input.file_name,
      input.file_path,
      input.file_size,
      input.mime_type,
      input.ocr_data !== null && input.ocr_data !== undefined
        ? JSON.stringify(input.ocr_data)
        : null,
      input.ocr_checked_at,
      ts,
      ts
    )
    .first<Record<string, unknown>>();
  if (!row) throw new Error("Failed to save student document");
  return mapDocument(row);
}

export async function reviewStudentDocument(params: {
  documentId: string;
  status: DocumentVerificationStatus;
  reviewerNote: string | null;
  reviewedBy: string;
}): Promise<boolean> {
  const db = requireD1();
  const ts = nowIso();
  const res = await db
    .prepare(
      `UPDATE student_documents
       SET status = ?, reviewer_note = ?, reviewed_at = ?, reviewed_by = ?, updated_at = ?
       WHERE id = ?`
    )
    .bind(params.status, params.reviewerNote, ts, params.reviewedBy, ts, params.documentId)
    .run();
  return (res.meta?.changes ?? 0) > 0;
}

// ============================================================================
// STUDENT MOTIVATION LETTERS
// ============================================================================

export async function listStudentLettersByProfile(
  profileId: string
): Promise<StudentMotivationLetter[]> {
  const db = requireD1();
  const { results } = await db
    .prepare(
      "SELECT * FROM student_motivation_letters WHERE student_profile_id = ? ORDER BY updated_at DESC"
    )
    .bind(profileId)
    .all<Record<string, unknown>>();
  return (results ?? []).map(mapLetter);
}

export async function listAllStudentLetters(): Promise<StudentMotivationLetter[]> {
  const db = requireD1();
  const { results } = await db
    .prepare("SELECT * FROM student_motivation_letters ORDER BY updated_at DESC")
    .all<Record<string, unknown>>();
  return (results ?? []).map(mapLetter);
}

export async function createStudentMotivationLetter(
  input: Record<string, unknown>
): Promise<StudentMotivationLetter> {
  const db = requireD1();
  const ts = nowIso();
  const id = newUuid();
  if (toBool(input.is_primary)) {
    await db
      .prepare("UPDATE student_motivation_letters SET is_primary = 0 WHERE student_profile_id = ?")
      .bind(input.student_profile_id)
      .run();
  }
  const row = await db
    .prepare(
      `INSERT INTO student_motivation_letters (
        id, student_profile_id, user_id, title, is_primary,
        target_company_name, target_company_address, target_city,
        target_contact_person, target_position_de, prompt_answers,
        subject_de, salutation_de, body_de, closing_de, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      RETURNING *`
    )
    .bind(
      id,
      input.student_profile_id,
      input.user_id,
      input.title ?? "Motivationsschreiben (Standard)",
      toIntBool(input.is_primary),
      input.target_company_name ?? "",
      input.target_company_address ?? "",
      input.target_city ?? "",
      input.target_contact_person ?? "",
      input.target_position_de ?? "",
      JSON.stringify(input.prompt_answers ?? {}),
      input.subject_de ?? "",
      input.salutation_de ?? "Sehr geehrte Damen und Herren,",
      input.body_de ?? "",
      input.closing_de ?? "Mit freundlichen Grüßen",
      ts,
      ts
    )
    .first<Record<string, unknown>>();
  if (!row) throw new Error("Failed to create motivation letter");
  return mapLetter(row);
}

export async function updateStudentMotivationLetter(
  id: string,
  ownerUserId: string,
  isAdmin: boolean,
  patch: Record<string, unknown>
): Promise<StudentMotivationLetter | null> {
  const db = requireD1();
  const existing = await db
    .prepare("SELECT * FROM student_motivation_letters WHERE id = ? LIMIT 1")
    .bind(id)
    .first<Record<string, unknown>>();
  if (!existing) return null;
  if (!isAdmin && String(existing.user_id) !== ownerUserId) return null;

  if (toBool(patch.is_primary)) {
    await db
      .prepare("UPDATE student_motivation_letters SET is_primary = 0 WHERE student_profile_id = ?")
      .bind(existing.student_profile_id)
      .run();
  }

  const allowed = [
    "title",
    "is_primary",
    "target_company_name",
    "target_company_address",
    "target_city",
    "target_contact_person",
    "target_position_de",
    "prompt_answers",
    "subject_de",
    "salutation_de",
    "body_de",
    "closing_de",
  ];
  const sets: string[] = ["updated_at = ?"];
  const bindings: unknown[] = [nowIso()];
  for (const key of allowed) {
    if (!(key in patch)) continue;
    sets.push(`${key} = ?`);
    if (key === "is_primary") bindings.push(toIntBool(patch[key]));
    else if (key === "prompt_answers") bindings.push(JSON.stringify(patch[key] ?? {}));
    else bindings.push(patch[key] ?? "");
  }
  bindings.push(id);
  const row = await db
    .prepare(`UPDATE student_motivation_letters SET ${sets.join(", ")} WHERE id = ? RETURNING *`)
    .bind(...bindings)
    .first<Record<string, unknown>>();
  return row ? mapLetter(row) : null;
}

export async function deleteStudentMotivationLetter(
  id: string,
  ownerUserId: string,
  isAdmin: boolean
): Promise<boolean> {
  const db = requireD1();
  const where = isAdmin ? "WHERE id = ?" : "WHERE id = ? AND user_id = ?";
  const bindings = isAdmin ? [id] : [id, ownerUserId];
  const res = await db
    .prepare(`DELETE FROM student_motivation_letters ${where}`)
    .bind(...bindings)
    .run();
  return (res.meta?.changes ?? 0) > 0;
}

export type { PortalSyncStatus };
