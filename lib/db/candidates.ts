import "server-only";
import {
  DbConstraintError,
  getD1,
  newUuid,
  nowIso,
  requireD1,
  toBool,
  toIntBool,
  todayUtcIso,
} from "./d1";
import { withDeadline } from "@/lib/requests/deadline";
import type { Candidate, CandidateCategory, GermanLevel } from "@/app/admin/candidates/types";
import {
  PUBLIC_CANDIDATE_FIELDS,
  toPublicCandidates,
  type PublicCandidate,
} from "@/lib/candidates/public-profile";

const SAMPLE_NAME_RE = /(^|[^a-z])(test|demo|sample|muster)([^a-z]|$)/i;

function mapCandidateRow(row: Record<string, unknown>): Candidate {
  return {
    id: String(row.id),
    full_name: String(row.full_name || ""),
    profession: String(row.profession || ""),
    experience_years: Number(row.experience_years ?? 0),
    german_level: (row.german_level || "A2") as GermanLevel,
    avatar_url: row.avatar_url ? String(row.avatar_url) : undefined,
    video_url: row.video_url ? String(row.video_url) : undefined,
    visa_status: toBool(row.visa_status),
    is_featured: toBool(row.is_featured),
    email: String(row.email || ""),
    phone: row.phone ? String(row.phone) : undefined,
    date_of_birth: row.date_of_birth ? String(row.date_of_birth) : undefined,
    category: (row.category || "azubi") as CandidateCategory,
    notes: row.notes ? String(row.notes) : undefined,
    publication_status: row.publication_status === "published" ? "published" : "draft",
    publication_valid_until: row.publication_valid_until
      ? String(row.publication_valid_until)
      : null,
    publication_consent_note: row.publication_consent_note
      ? String(row.publication_consent_note)
      : null,
    publication_reviewed_at: row.publication_reviewed_at
      ? String(row.publication_reviewed_at)
      : null,
    publication_reviewed_by: row.publication_reviewed_by
      ? String(row.publication_reviewed_by)
      : null,
    created_at: String(row.created_at || ""),
    updated_at: String(row.updated_at || ""),
  };
}

function hydratePublicRow(row: Record<string, unknown>): Record<string, unknown> {
  return {
    ...row,
    visa_status: toBool(row.visa_status),
    is_featured: toBool(row.is_featured),
  };
}

type CandidateResult = { data: PublicCandidate[] | null; error: string | null };

async function queryPublishedCandidates(
  options: {
    limit?: number;
    featuredOnly?: boolean;
    category?: CandidateCategory;
    germanLevel?: GermanLevel;
  } = {}
): Promise<CandidateResult> {
  try {
    const db = getD1();
    if (!db) return { data: [], error: null };

    const clauses: string[] = ["publication_status = 'published'", "publication_valid_until >= ?"];
    const bindings: unknown[] = [todayUtcIso()];

    if (options.featuredOnly) {
      clauses.push("is_featured = 1");
    }
    if (options.category) {
      clauses.push("category = ?");
      bindings.push(options.category);
    }
    if (options.germanLevel) {
      clauses.push("german_level = ?");
      bindings.push(options.germanLevel);
    }

    const limitSql = options.limit ? " LIMIT ?" : "";
    if (options.limit) bindings.push(options.limit);

    const { results } = await withDeadline(
      () =>
        db
          .prepare(
            `SELECT ${PUBLIC_CANDIDATE_FIELDS} FROM candidates WHERE ${clauses.join(" AND ")} ORDER BY created_at DESC${limitSql}`
          )
          .bind(...bindings)
          .all<Record<string, unknown>>(),
      4500
    );

    return {
      data: toPublicCandidates((results ?? []).map(hydratePublicRow)),
      error: null,
    };
  } catch {
    return { data: null, error: "Profile konnten nicht geladen werden." };
  }
}

export async function getFeaturedCandidates(): Promise<CandidateResult> {
  return queryPublishedCandidates();
}

export async function getHomepageFeaturedCandidates(): Promise<CandidateResult> {
  return queryPublishedCandidates({ limit: 20, featuredOnly: true });
}

export async function getPublicCandidates(filters?: {
  category?: CandidateCategory;
  germanLevel?: GermanLevel;
}): Promise<CandidateResult> {
  return queryPublishedCandidates(filters);
}

export async function getPublicCandidateById(id: string): Promise<PublicCandidate | null> {
  if (!id || id.startsWith("dmf-pool-")) return null;
  try {
    const db = getD1();
    if (!db) return null;
    const row = await db
      .prepare(
        `SELECT ${PUBLIC_CANDIDATE_FIELDS} FROM candidates WHERE id = ? AND publication_status = 'published' AND publication_valid_until >= ? LIMIT 1`
      )
      .bind(id, todayUtcIso())
      .first<Record<string, unknown>>();
    if (!row) return null;
    return toPublicCandidates([hydratePublicRow(row)])[0] ?? null;
  } catch {
    return null;
  }
}

export async function getAvailableCategories(): Promise<CandidateCategory[]> {
  try {
    const db = getD1();
    if (!db) return [];
    const { results } = await db
      .prepare(
        "SELECT DISTINCT category FROM candidates WHERE publication_status = 'published' AND publication_valid_until >= ? AND category IS NOT NULL"
      )
      .bind(todayUtcIso())
      .all<{ category: string }>();
    return (results ?? []).map((r: { category: string }) => r.category as CandidateCategory);
  } catch {
    return [];
  }
}

export async function getAvailableGermanLevels(): Promise<GermanLevel[]> {
  try {
    const db = getD1();
    if (!db) return [];
    const { results } = await db
      .prepare(
        "SELECT DISTINCT german_level FROM candidates WHERE publication_status = 'published' AND publication_valid_until >= ? AND german_level IS NOT NULL"
      )
      .bind(todayUtcIso())
      .all<{ german_level: string }>();
    const order = ["A1", "A2", "B1", "B2", "C1", "C2"];
    return (results ?? [])
      .map((r: { german_level: string }) => r.german_level as GermanLevel)
      .sort((a: GermanLevel, b: GermanLevel) => order.indexOf(a) - order.indexOf(b));
  } catch {
    return [];
  }
}

// ============================================================================
// ADMIN CRUD (Replicates dmf_review_candidate trigger rules)
// ============================================================================

export async function listAdminCandidates(): Promise<Candidate[]> {
  const db = requireD1();
  const { results } = await db
    .prepare("SELECT * FROM candidates ORDER BY created_at DESC")
    .all<Record<string, unknown>>();
  return (results ?? []).map(mapCandidateRow);
}

export async function getAdminCandidateById(id: string): Promise<Candidate | null> {
  const db = requireD1();
  const row = await db
    .prepare("SELECT * FROM candidates WHERE id = ? LIMIT 1")
    .bind(id)
    .first<Record<string, unknown>>();
  return row ? mapCandidateRow(row) : null;
}

const PUBLIC_CONTENT_FIELDS = [
  "category",
  "profession",
  "experience_years",
  "german_level",
  "visa_status",
  "avatar_url",
  "video_url",
] as const;

export async function createAdminCandidate(input: Record<string, unknown>): Promise<Candidate> {
  const db = requireD1();
  if (input.publication_status && input.publication_status !== "draft") {
    throw new DbConstraintError("23514", "Save a draft before reviewing publication");
  }
  const id = newUuid();
  const ts = nowIso();
  const row = await db
    .prepare(
      `INSERT INTO candidates (
        id, full_name, profession, experience_years, german_level,
        avatar_url, video_url, visa_status, is_featured, email, phone,
        date_of_birth, category, notes, publication_status, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'draft', ?, ?)
      RETURNING *`
    )
    .bind(
      id,
      String(input.full_name || ""),
      String(input.profession || ""),
      Number(input.experience_years ?? 0),
      String(input.german_level || "A2"),
      input.avatar_url ?? null,
      input.video_url ?? null,
      toIntBool(input.visa_status),
      toIntBool(input.is_featured),
      input.email ?? null,
      input.phone ?? null,
      input.date_of_birth ?? null,
      input.category ?? null,
      input.notes ?? null,
      ts,
      ts
    )
    .first<Record<string, unknown>>();
  if (!row) throw new Error("Failed to create candidate");
  return mapCandidateRow(row);
}

export async function updateAdminCandidate(
  id: string,
  patch: Record<string, unknown>
): Promise<Candidate | null> {
  const db = requireD1();
  const existing = await getAdminCandidateById(id);
  if (!existing) return null;

  const allowedKeys = [
    "full_name",
    "profession",
    "experience_years",
    "german_level",
    "avatar_url",
    "video_url",
    "visa_status",
    "is_featured",
    "email",
    "phone",
    "date_of_birth",
    "category",
    "notes",
  ] as const;

  const setClauses: string[] = ["updated_at = ?"];
  const bindings: unknown[] = [nowIso()];
  let publicContentChanged = false;

  for (const key of allowedKeys) {
    if (!(key in patch)) continue;
    const rawVal = patch[key];
    const dbVal =
      key === "visa_status" || key === "is_featured"
        ? toIntBool(rawVal)
        : rawVal === undefined
          ? null
          : rawVal;
    setClauses.push(`${key} = ?`);
    bindings.push(dbVal);

    if ((PUBLIC_CONTENT_FIELDS as readonly string[]).includes(key)) {
      const oldVal = existing[key as keyof Candidate];
      const nextComparable = key === "visa_status" ? Boolean(dbVal) : dbVal === "" ? null : dbVal;
      const oldComparable = oldVal === "" ? null : oldVal;
      if (oldComparable !== nextComparable) {
        publicContentChanged = true;
      }
    }
  }

  // Replicate dmf_review_candidate: changing public content requires re-review (resets to draft).
  if (publicContentChanged && existing.publication_status === "published") {
    setClauses.push("publication_status = 'draft'");
  }

  bindings.push(id);
  const row = await db
    .prepare(`UPDATE candidates SET ${setClauses.join(", ")} WHERE id = ? RETURNING *`)
    .bind(...bindings)
    .first<Record<string, unknown>>();
  return row ? mapCandidateRow(row) : null;
}

export async function publishAdminCandidate(params: {
  id: string;
  validUntil: string;
  consentNote: string;
  adminUserId: string;
  isAdmin: boolean;
}): Promise<Candidate | null> {
  if (!params.isAdmin) {
    throw new DbConstraintError("42501", "Admin review required");
  }
  const db = requireD1();
  const existing = await getAdminCandidateById(params.id);
  if (!existing) return null;

  if (!params.validUntil || params.validUntil < todayUtcIso()) {
    throw new DbConstraintError("23514", "Publication validity must not be in the past");
  }
  const note = params.consentNote.trim();
  if (note.length < 10 || note.length > 1000) {
    throw new DbConstraintError("23514", "Consent note must be 10-1000 characters");
  }
  if ((existing.profession || "").trim().length <= 1) {
    throw new DbConstraintError("23514", "Profession required for publication");
  }
  if (
    SAMPLE_NAME_RE.test(existing.full_name || "") ||
    SAMPLE_NAME_RE.test(existing.profession || "") ||
    (existing.video_url || "").includes("dQw4w9WgXcQ")
  ) {
    throw new DbConstraintError("23514", "Sample content cannot be published");
  }

  const ts = nowIso();
  const row = await db
    .prepare(
      `UPDATE candidates
       SET publication_status = 'published',
           publication_valid_until = ?,
           publication_consent_note = ?,
           publication_reviewed_at = ?,
           publication_reviewed_by = ?,
           updated_at = ?
       WHERE id = ?
       RETURNING *`
    )
    .bind(params.validUntil, note, ts, params.adminUserId, ts, params.id)
    .first<Record<string, unknown>>();
  return row ? mapCandidateRow(row) : null;
}

export async function unpublishAdminCandidate(id: string): Promise<boolean> {
  const db = requireD1();
  const res = await db
    .prepare("UPDATE candidates SET publication_status = 'draft', updated_at = ? WHERE id = ?")
    .bind(nowIso(), id)
    .run();
  return (res.meta?.changes ?? 0) > 0;
}

export async function deleteAdminCandidate(id: string): Promise<Candidate | null> {
  const db = requireD1();
  const existing = await getAdminCandidateById(id);
  if (!existing) return null;
  await db.prepare("DELETE FROM candidates WHERE id = ?").bind(id).run();
  return existing;
}
