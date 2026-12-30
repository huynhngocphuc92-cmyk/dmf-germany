import "server-only";
import {
  DbConstraintError,
  type D1PreparedStatementLike,
  newUuid,
  nowIso,
  parseJsonField,
  requireD1,
  sha256Hex,
  todayUtcIso,
} from "./d1";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const HEX_64_RE = /^[a-f0-9]{64}$/;
const encoder = new TextEncoder();

export interface IntakeNotificationJob {
  id: string;
  attemptToken: string;
  channel: "email" | "telegram" | "auto_reply";
  kind: "contact" | "profile" | "lead";
  payload: Record<string, unknown>;
}

export interface NotificationHealthCounts {
  pending: number;
  failed: number;
  staleSending: number;
  exhausted: number;
  oldestPendingSeconds: number;
  due: number;
}

function nullIfEmpty(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value;
  return trimmed.length > 0 ? trimmed : null;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** Canonical JSON serialization so idempotency hashes are stable across key order. */
function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => a.localeCompare(b));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(",")}}`;
}

export async function receiveIntake(
  id: string,
  kind: "contact" | "profile" | "lead",
  payload: Record<string, unknown>
): Promise<{ duplicate: boolean }> {
  if (
    !UUID_RE.test(id) ||
    !["contact", "profile", "lead"].includes(kind) ||
    !isPlainObject(payload)
  ) {
    throw new DbConstraintError("22023", "Invalid intake");
  }
  const email = typeof payload.email === "string" ? payload.email.trim() : "";
  const serialized = canonicalJson(payload);
  if (encoder.encode(serialized).byteLength > 30000 || !email || email.length > 320) {
    throw new DbConstraintError("22023", "Invalid intake");
  }

  const db = requireD1();
  const digest = await sha256Hex(serialized);

  // Check existing idempotency key first before touching other tables.
  const existing = await db
    .prepare("SELECT kind, payload_hash, payload FROM intake_submissions WHERE id = ?")
    .bind(id)
    .first<{ kind: string; payload_hash: string; payload: string }>();

  if (existing) {
    if (
      existing.kind !== kind ||
      (existing.payload_hash !== digest &&
        canonicalJson(JSON.parse(existing.payload)) !== serialized)
    ) {
      throw new DbConstraintError("23505", "Idempotency conflict");
    }
    return { duplicate: true };
  }

  let profileId: string | null = null;
  let candidateCode: string | null = null;
  if (kind === "profile") {
    const rawCandidateId = typeof payload.candidateId === "string" ? payload.candidateId : "";
    if (!UUID_RE.test(rawCandidateId)) {
      throw new DbConstraintError("P0002", "Profile unavailable");
    }
    const candidate = await db
      .prepare(
        "SELECT id FROM candidates WHERE id = ? AND publication_status = 'published' AND publication_valid_until >= ?"
      )
      .bind(rawCandidateId, todayUtcIso())
      .first<{ id: string }>();
    if (!candidate) {
      throw new DbConstraintError("P0002", "Profile unavailable");
    }
    profileId = rawCandidateId;
    candidateCode = rawCandidateId.slice(0, 8).toUpperCase();
  }

  const ts = nowIso();
  const recordId = newUuid();
  const campaignJson = isPlainObject(payload.campaign) ? JSON.stringify(payload.campaign) : "{}";
  const sourcePath =
    typeof payload.sourcePath === "string" ? payload.sourcePath.slice(0, 300) : null;

  const statements: D1PreparedStatementLike[] = [
    db
      .prepare(
        "INSERT INTO intake_submissions (id, kind, payload, payload_hash, record_id, created_at) VALUES (?, ?, ?, ?, ?, ?)"
      )
      .bind(id, kind, serialized, digest, recordId, ts),
  ];

  if (kind === "lead") {
    statements.push(
      db
        .prepare(
          `INSERT INTO leads (id, email, company, phone, interest, session_id, source, status, source_path, campaign, created_at, updated_at, workflow_version)
           VALUES (?, ?, ?, ?, ?, ?, 'chatbot', 'new', ?, ?, ?, ?, 0)`
        )
        .bind(
          recordId,
          payload.email as string,
          nullIfEmpty(payload.company),
          nullIfEmpty(payload.phone),
          typeof payload.interest === "string" ? payload.interest : null,
          typeof payload.sessionId === "string" ? payload.sessionId : null,
          sourcePath,
          campaignJson,
          ts,
          ts
        )
    );
  } else {
    const headcount =
      typeof payload.headcount === "number" && Number.isInteger(payload.headcount)
        ? payload.headcount
        : typeof payload.headcount === "string" && /^\d+$/.test(payload.headcount)
          ? Number.parseInt(payload.headcount, 10)
          : null;
    statements.push(
      db
        .prepare(
          `INSERT INTO inquiries (
            id, client_name, email, phone, company, message, type, status,
            candidate_id, candidate_code, request_purpose, service, headcount,
            work_location, start_window, source_path, campaign, created_at, updated_at, workflow_version
          ) VALUES (?, ?, ?, ?, ?, ?, ?, 'new', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0)`
        )
        .bind(
          recordId,
          typeof payload.name === "string" ? payload.name : null,
          payload.email as string,
          nullIfEmpty(payload.phone),
          nullIfEmpty(payload.company),
          typeof payload.message === "string" ? payload.message : null,
          kind,
          profileId,
          candidateCode,
          typeof payload.requestPurpose === "string" ? payload.requestPurpose : null,
          typeof payload.service === "string" ? payload.service : null,
          headcount,
          typeof payload.location === "string" ? payload.location.slice(0, 200) : null,
          typeof payload.timing === "string" ? payload.timing.slice(0, 200) : null,
          sourcePath,
          campaignJson,
          ts,
          ts
        )
    );
  }

  const channels: Array<"email" | "telegram" | "auto_reply"> =
    kind === "lead" ? ["email", "telegram"] : ["email", "telegram", "auto_reply"];
  for (const channel of channels) {
    statements.push(
      db
        .prepare(
          `INSERT INTO notification_deliveries (id, submission_id, channel, status, attempts, updated_at, next_attempt_at)
           VALUES (?, ?, ?, 'pending', 0, ?, ?)`
        )
        .bind(newUuid(), id, channel, ts, ts)
    );
  }

  try {
    await db.batch(statements);
    return { duplicate: false };
  } catch (err) {
    // Handle race where a concurrent request inserted the same idempotency key first.
    const raced = await db
      .prepare("SELECT kind, payload_hash, payload FROM intake_submissions WHERE id = ?")
      .bind(id)
      .first<{ kind: string; payload_hash: string; payload: string }>();
    if (raced) {
      if (
        raced.kind !== kind ||
        (raced.payload_hash !== digest && canonicalJson(JSON.parse(raced.payload)) !== serialized)
      ) {
        throw new DbConstraintError("23505", "Idempotency conflict");
      }
      return { duplicate: true };
    }
    throw err;
  }
}

export async function saveChatSession(params: {
  sessionId: string;
  ownerToken: string;
  messages: unknown[];
  leadData?: Record<string, unknown>;
}): Promise<boolean> {
  const { sessionId, ownerToken, messages, leadData = {} } = params;
  if (
    !sessionId ||
    sessionId.length > 200 ||
    !HEX_64_RE.test(ownerToken) ||
    !Array.isArray(messages) ||
    messages.length > 200 ||
    !isPlainObject(leadData)
  ) {
    throw new DbConstraintError("22023", "Invalid chat input");
  }
  const messagesJson = JSON.stringify(messages);
  const leadJson = JSON.stringify(leadData);
  if (
    encoder.encode(messagesJson).byteLength > 1000000 ||
    encoder.encode(leadJson).byteLength > 10000
  ) {
    throw new DbConstraintError("22023", "Invalid chat input");
  }

  const db = requireD1();
  const tokenHash = await sha256Hex(ownerToken);
  const ts = nowIso();

  // Legacy rows have owner_token_hash = NULL; SQL equality (NULL = ?) evaluates false,
  // so they can never be claimed by guessing a session ID.
  const row = await db
    .prepare(
      `INSERT INTO chat_sessions (
        id, session_id, owner_token_hash, messages, message_count,
        lead_email, lead_company, lead_phone, lead_interest, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(session_id) DO UPDATE SET
        messages = excluded.messages,
        message_count = excluded.message_count,
        lead_email = COALESCE(excluded.lead_email, chat_sessions.lead_email),
        lead_company = COALESCE(excluded.lead_company, chat_sessions.lead_company),
        lead_phone = COALESCE(excluded.lead_phone, chat_sessions.lead_phone),
        lead_interest = COALESCE(excluded.lead_interest, chat_sessions.lead_interest),
        updated_at = excluded.updated_at
      WHERE chat_sessions.owner_token_hash = ?
      RETURNING id`
    )
    .bind(
      newUuid(),
      sessionId,
      tokenHash,
      messagesJson,
      messages.length,
      nullIfEmpty(leadData.email),
      nullIfEmpty(leadData.company),
      nullIfEmpty(leadData.phone),
      nullIfEmpty(leadData.interest),
      ts,
      ts,
      tokenHash
    )
    .first<{ id: string }>();

  return Boolean(row?.id);
}

function backoffSeconds(attemptsBeforeIncrement: number): number {
  const exp = Math.min(Math.max(attemptsBeforeIncrement, 0), 6);
  return Math.min(3600, 60 * 2 ** exp);
}

export async function claimNotificationRetry(
  id: string,
  manual = false
): Promise<IntakeNotificationJob | null> {
  if (!UUID_RE.test(id)) return null;
  const db = requireD1();
  const nowMs = Date.now();
  const now = new Date(nowMs).toISOString();
  const leaseUntil = new Date(nowMs + 5 * 60 * 1000).toISOString();
  const attemptToken = newUuid();

  const existing = await db
    .prepare("SELECT attempts FROM notification_deliveries WHERE id = ?")
    .bind(id)
    .first<{ attempts: number }>();
  if (!existing) return null;

  const nextAttemptAt = new Date(
    nowMs + (5 * 60 + backoffSeconds(existing.attempts)) * 1000
  ).toISOString();

  const claimed = await db
    .prepare(
      `UPDATE notification_deliveries
       SET status = 'sending',
           attempts = attempts + 1,
           attempt_token = ?,
           lease_until = ?,
           next_attempt_at = ?,
           updated_at = ?
       WHERE id = ?
         AND attempts < 5
         AND sent_at IS NULL
         AND (
           status IN ('pending', 'failed')
           OR (? = 1 AND status = 'skipped')
           OR (status = 'sending' AND (lease_until IS NULL OR lease_until < ?))
         )
         AND (? = 1 OR next_attempt_at <= ?)
       RETURNING id, submission_id, channel, attempt_token`
    )
    .bind(
      attemptToken,
      leaseUntil,
      nextAttemptAt,
      now,
      id,
      manual ? 1 : 0,
      now,
      manual ? 1 : 0,
      now
    )
    .first<{
      id: string;
      submission_id: string;
      channel: "email" | "telegram" | "auto_reply";
      attempt_token: string;
    }>();

  if (!claimed) return null;

  const submission = await db
    .prepare("SELECT kind, payload FROM intake_submissions WHERE id = ?")
    .bind(claimed.submission_id)
    .first<{ kind: "contact" | "profile" | "lead"; payload: string }>();
  if (!submission) return null;

  return {
    id: claimed.id,
    attemptToken: claimed.attempt_token,
    channel: claimed.channel,
    kind: submission.kind,
    payload: parseJsonField<Record<string, unknown>>(submission.payload, {}),
  };
}

export async function claimNotificationBatch(): Promise<IntakeNotificationJob[]> {
  const db = requireD1();
  const now = nowIso();
  const { results } = await db
    .prepare(
      `SELECT id FROM notification_deliveries
       WHERE attempts < 5
         AND sent_at IS NULL
         AND next_attempt_at <= ?
         AND (
           status IN ('pending', 'failed')
           OR (status = 'sending' AND (lease_until IS NULL OR lease_until < ?))
         )
       ORDER BY next_attempt_at ASC, id ASC
       LIMIT 3`
    )
    .bind(now, now)
    .all<{ id: string }>();

  const jobs: IntakeNotificationJob[] = [];
  for (const row of results ?? []) {
    const job = await claimNotificationRetry(row.id, false);
    if (job) jobs.push(job);
  }
  return jobs;
}

export async function finishNotification(
  id: string,
  attemptToken: string,
  status: "sent" | "failed" | "skipped",
  error: string | null = null
): Promise<boolean> {
  if (!["sent", "failed", "skipped"].includes(status) || (error ?? "").length > 100) {
    throw new DbConstraintError("22023", "Invalid delivery result");
  }
  const db = requireD1();
  const nowMs = Date.now();
  const now = new Date(nowMs).toISOString();

  const current = await db
    .prepare("SELECT attempts FROM notification_deliveries WHERE id = ?")
    .bind(id)
    .first<{ attempts: number }>();
  const nextAttemptAt = new Date(
    nowMs + backoffSeconds((current?.attempts ?? 1) - 1) * 1000
  ).toISOString();

  const result = await db
    .prepare(
      `UPDATE notification_deliveries
       SET status = ?,
           last_error = ?,
           lease_until = NULL,
           next_attempt_at = ?,
           sent_at = CASE WHEN ? = 'sent' THEN ? ELSE sent_at END,
           updated_at = ?
       WHERE id = ?
         AND attempt_token = ?
         AND status = 'sending'
         AND lease_until > ?`
    )
    .bind(status, error, nextAttemptAt, status, now, now, id, attemptToken, now)
    .run();

  return (result.meta?.changes ?? 0) > 0;
}

export async function listPendingNotificationIdsForSubmission(
  submissionId: string
): Promise<string[]> {
  const db = requireD1();
  const { results } = await db
    .prepare(
      "SELECT id FROM notification_deliveries WHERE submission_id = ? AND status = 'pending'"
    )
    .bind(submissionId)
    .all<{ id: string }>();
  return (results ?? []).map((r: { id: string }) => r.id);
}

export async function listNotificationDeliveries(options: {
  includeSent: boolean;
  page: number;
  pageSize: number;
}): Promise<{
  rows: Array<{
    id: string;
    submission_id: string;
    channel: string;
    status: string;
    attempts: number;
    last_error: string | null;
    updated_at: string;
  }>;
  total: number;
}> {
  const db = requireD1();
  const where = options.includeSent ? "" : "WHERE status <> 'sent'";
  const offset = (options.page - 1) * options.pageSize;

  const [countRow, listRes] = await Promise.all([
    db
      .prepare(`SELECT COUNT(*) AS cnt FROM notification_deliveries ${where}`)
      .first<{ cnt: number }>(),
    db
      .prepare(
        `SELECT id, submission_id, channel, status, attempts, last_error, updated_at
         FROM notification_deliveries
         ${where}
         ORDER BY updated_at DESC, id ASC
         LIMIT ? OFFSET ?`
      )
      .bind(options.pageSize, offset)
      .all<{
        id: string;
        submission_id: string;
        channel: string;
        status: string;
        attempts: number;
        last_error: string | null;
        updated_at: string;
      }>(),
  ]);

  return {
    rows: listRes.results ?? [],
    total: Number(countRow?.cnt ?? 0),
  };
}

export async function getNotificationHealth(): Promise<NotificationHealthCounts> {
  const db = requireD1();
  const now = nowIso();
  const row = await db
    .prepare(
      `SELECT
         SUM(CASE WHEN status = 'pending' THEN 1 ELSE 0 END) AS pending,
         SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END) AS failed,
         SUM(CASE WHEN status = 'sending' AND (lease_until IS NULL OR lease_until < ?) THEN 1 ELSE 0 END) AS staleSending,
         SUM(CASE WHEN attempts >= 5 AND status NOT IN ('sent', 'skipped') THEN 1 ELSE 0 END) AS exhausted,
         MIN(CASE WHEN status = 'pending' THEN updated_at ELSE NULL END) AS oldestPendingAt,
         SUM(CASE WHEN next_attempt_at <= ? AND attempts < 5 AND status IN ('pending', 'failed') THEN 1 ELSE 0 END) AS due
       FROM notification_deliveries`
    )
    .bind(now, now)
    .first<{
      pending: number | null;
      failed: number | null;
      staleSending: number | null;
      exhausted: number | null;
      oldestPendingAt: string | null;
      due: number | null;
    }>();

  let oldestPendingSeconds = 0;
  if (row?.oldestPendingAt) {
    const diff = Math.floor((Date.now() - Date.parse(row.oldestPendingAt)) / 1000);
    oldestPendingSeconds = Number.isFinite(diff) && diff > 0 ? diff : 0;
  }

  return {
    pending: Number(row?.pending ?? 0),
    failed: Number(row?.failed ?? 0),
    staleSending: Number(row?.staleSending ?? 0),
    exhausted: Number(row?.exhausted ?? 0),
    oldestPendingSeconds,
    due: Number(row?.due ?? 0),
  };
}

export async function checkD1RateLimit(
  key: string,
  limit: number,
  windowSeconds: number
): Promise<{ success: boolean; remaining: number; resetIn: number }> {
  if (
    key.length !== 64 ||
    limit < 1 ||
    limit > 1000 ||
    windowSeconds < 1 ||
    windowSeconds > 86400
  ) {
    throw new DbConstraintError("22023", "Invalid limit");
  }
  const db = requireD1();
  const nowMs = Date.now();
  const now = new Date(nowMs).toISOString();
  const cutoff = new Date(nowMs - 86400 * 1000).toISOString();
  const newExpires = new Date(nowMs + windowSeconds * 1000).toISOString();

  await db
    .prepare("DELETE FROM intake_rate_limits WHERE expires_at < ?")
    .bind(cutoff)
    .run()
    .catch(() => null);

  const row = await db
    .prepare(
      `INSERT INTO intake_rate_limits (key, count, expires_at)
       VALUES (?, 1, ?)
       ON CONFLICT(key) DO UPDATE SET
         count = CASE WHEN intake_rate_limits.expires_at <= ? THEN 1 ELSE MIN(intake_rate_limits.count + 1, ?) END,
         expires_at = CASE WHEN intake_rate_limits.expires_at <= ? THEN ? ELSE intake_rate_limits.expires_at END
       RETURNING count, expires_at`
    )
    .bind(key, newExpires, now, limit + 1, now, newExpires)
    .first<{ count: number; expires_at: string }>();

  const count = Number(row?.count ?? 1);
  const expiresMs = row?.expires_at ? Date.parse(row.expires_at) : nowMs + windowSeconds * 1000;
  return {
    success: count <= limit,
    remaining: Math.max(limit - count, 0),
    resetIn: Math.max(1, Math.ceil((expiresMs - nowMs) / 1000)),
  };
}
