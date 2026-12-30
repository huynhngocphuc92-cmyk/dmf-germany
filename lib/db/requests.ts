import "server-only";
import { DbConstraintError, nowIso, parseJsonField, requireD1, todayBerlinIso } from "./d1";
import type { Inquiry, InquiryStatus } from "@/app/admin/requests/types";
import type { InboxRequest, RequestOwner } from "@/app/admin/requests/inbox-types";
import type { Lead } from "@/app/admin/leads/actions";
import type { ChatMessage, ChatSession } from "@/app/admin/chats/actions";

function mapInboxRow(row: Record<string, unknown>): InboxRequest {
  return {
    ...(row as unknown as InboxRequest),
    campaign: parseJsonField<Record<string, string>>(row.campaign, {}),
    workflow_version: Number(row.workflow_version ?? 0),
    headcount: row.headcount === null || row.headcount === undefined ? null : Number(row.headcount),
  };
}

export async function listRequestAssignees(): Promise<RequestOwner[]> {
  const db = requireD1();
  const { results } = await db
    .prepare(
      "SELECT id, email AS label FROM users WHERE role = 'admin' AND is_anonymous = 0 ORDER BY email ASC, id ASC"
    )
    .all<{ id: string; label: string }>();
  return results ?? [];
}

export async function queryRequestInbox(
  filters: {
    q?: string;
    stage: string;
    kind: string;
    owner: string;
    due: string;
    page: number;
  },
  adminUserId: string
): Promise<{ rows: InboxRequest[]; total: number; owners: RequestOwner[] }> {
  const db = requireD1();
  const clauses: string[] = [];
  const bindings: unknown[] = [];

  if (filters.q) {
    const escaped = filters.q.replace(/[\\%_]/g, "\\$&");
    clauses.push("lower(search_text) LIKE lower(?) ESCAPE '\\'");
    bindings.push(`%${escaped}%`);
  }
  if (filters.stage !== "all") {
    clauses.push("stage = ?");
    bindings.push(filters.stage);
  }
  if (filters.kind !== "all") {
    clauses.push("kind = ?");
    bindings.push(filters.kind);
  }
  if (filters.owner === "mine") {
    clauses.push("assigned_to = ?");
    bindings.push(adminUserId);
  } else if (filters.owner === "unassigned") {
    clauses.push("assigned_to IS NULL");
  }
  if (filters.due === "overdue") {
    clauses.push("follow_up_on < ? AND stage <> 'closed'");
    bindings.push(todayBerlinIso());
  }

  const whereSql = clauses.length ? `WHERE ${clauses.join(" AND ")}` : "";
  const offset = (filters.page - 1) * 25;

  const [countRow, listRes, owners] = await Promise.all([
    db
      .prepare(`SELECT COUNT(*) AS cnt FROM dmf_request_inbox ${whereSql}`)
      .bind(...bindings)
      .first<{ cnt: number }>(),
    db
      .prepare(
        `SELECT * FROM dmf_request_inbox ${whereSql}
         ORDER BY created_at DESC, id DESC, source ASC
         LIMIT 25 OFFSET ?`
      )
      .bind(...bindings, offset)
      .all<Record<string, unknown>>(),
    listRequestAssignees(),
  ]);

  return {
    rows: (listRes.results ?? []).map(mapInboxRow),
    total: Number(countRow?.cnt ?? 0),
    owners,
  };
}

export async function getRequestInboxDetail(
  source: "inquiry" | "lead",
  id: string
): Promise<InboxRequest | null> {
  const db = requireD1();
  const row = await db
    .prepare("SELECT * FROM dmf_request_inbox WHERE source = ? AND id = ? LIMIT 1")
    .bind(source, id)
    .first<Record<string, unknown>>();
  return row ? mapInboxRow(row) : null;
}

export async function countNewInboxRequests(): Promise<number> {
  const db = requireD1();
  const row = await db
    .prepare("SELECT COUNT(*) AS cnt FROM dmf_request_inbox WHERE status = 'new'")
    .first<{ cnt: number }>();
  return Number(row?.cnt ?? 0);
}

export async function saveRequestWorkflowRecord(params: {
  source: "inquiry" | "lead";
  id: string;
  version: number;
  status: string;
  assignedTo: string | null;
  followUpOn: string | null;
  nextAction: string | null;
  notes: string | null;
}): Promise<boolean> {
  const db = requireD1();
  if (params.notes && params.notes.length > 10000) {
    throw new DbConstraintError("23514", "Notes too long");
  }
  if (params.assignedTo) {
    const owner = await db
      .prepare("SELECT id FROM users WHERE id = ? AND role = 'admin' AND is_anonymous = 0")
      .bind(params.assignedTo)
      .first<{ id: string }>();
    if (!owner) {
      throw new DbConstraintError("23514", "Owner must be an existing administrator");
    }
  }

  const table = params.source === "lead" ? "leads" : "inquiries";
  const res = await db
    .prepare(
      `UPDATE ${table}
       SET status = ?,
           assigned_to = ?,
           follow_up_on = ?,
           next_action = ?,
           notes = ?,
           workflow_version = workflow_version + 1,
           updated_at = ?
       WHERE id = ? AND workflow_version = ?`
    )
    .bind(
      params.status,
      params.assignedTo,
      params.followUpOn,
      params.nextAction,
      params.notes,
      nowIso(),
      params.id,
      params.version
    )
    .run();

  return (res.meta?.changes ?? 0) > 0;
}

// ============================================================================
// INQUIRIES
// ============================================================================

export async function listInquiries(): Promise<Inquiry[]> {
  const db = requireD1();
  const { results } = await db
    .prepare("SELECT * FROM inquiries ORDER BY created_at DESC")
    .all<Inquiry>();
  return results ?? [];
}

export async function listInquiriesByEmail(email: string, limit = 20): Promise<Inquiry[]> {
  const db = requireD1();
  const { results } = await db
    .prepare(
      "SELECT id, client_name, company, message, status, created_at FROM inquiries WHERE lower(email) = lower(?) ORDER BY created_at DESC LIMIT ?"
    )
    .bind(email, limit)
    .all<Inquiry>();
  return results ?? [];
}

export async function getInquiryById(id: string): Promise<Inquiry | null> {
  const db = requireD1();
  return db.prepare("SELECT * FROM inquiries WHERE id = ? LIMIT 1").bind(id).first<Inquiry>();
}

export async function createEmployerDataRoomInquiry(input: {
  id: string;
  clientName: string;
  email: string;
  phone: string | null;
  company: string;
  message: string;
  candidateCode: string;
}): Promise<void> {
  const db = requireD1();
  const ts = nowIso();
  await db
    .prepare(
      `INSERT INTO inquiries (
        id, client_name, email, phone, company, message, type, candidate_code, status, campaign, created_at, updated_at, workflow_version
      ) VALUES (?, ?, ?, ?, ?, ?, 'profile', ?, 'new', '{}', ?, ?, 0)`
    )
    .bind(
      input.id,
      input.clientName,
      input.email.toLowerCase(),
      input.phone,
      input.company,
      input.message,
      input.candidateCode.slice(0, 20),
      ts,
      ts
    )
    .run();
}

export async function updateInquiryStatusById(id: string, status: InquiryStatus): Promise<boolean> {
  const db = requireD1();
  const res = await db
    .prepare(
      "UPDATE inquiries SET status = ?, updated_at = ?, workflow_version = workflow_version + 1 WHERE id = ?"
    )
    .bind(status, nowIso(), id)
    .run();
  return (res.meta?.changes ?? 0) > 0;
}

export async function deleteInquiryById(id: string): Promise<boolean> {
  const db = requireD1();
  const res = await db.prepare("DELETE FROM inquiries WHERE id = ?").bind(id).run();
  return (res.meta?.changes ?? 0) > 0;
}

// ============================================================================
// LEADS
// ============================================================================

export async function listLeads(options?: {
  status?: string | null;
  limit?: number;
  offset?: number;
}): Promise<{ leads: Lead[]; total: number }> {
  const db = requireD1();
  const clauses: string[] = [];
  const bindings: unknown[] = [];
  if (options?.status) {
    clauses.push("status = ?");
    bindings.push(options.status);
  }
  const where = clauses.length ? `WHERE ${clauses.join(" AND ")}` : "";
  const limitSql =
    options?.limit !== undefined
      ? `LIMIT ${Math.max(1, Math.min(200, options.limit))} OFFSET ${Math.max(0, options.offset ?? 0)}`
      : "";

  const [countRow, res] = await Promise.all([
    db
      .prepare(`SELECT COUNT(*) AS cnt FROM leads ${where}`)
      .bind(...bindings)
      .first<{ cnt: number }>(),
    db
      .prepare(`SELECT * FROM leads ${where} ORDER BY created_at DESC ${limitSql}`)
      .bind(...bindings)
      .all<Lead>(),
  ]);

  return {
    leads: res.results ?? [],
    total: Number(countRow?.cnt ?? 0),
  };
}

export async function updateLeadStatusById(id: string, status: Lead["status"]): Promise<boolean> {
  const db = requireD1();
  const res = await db
    .prepare(
      "UPDATE leads SET status = ?, updated_at = ?, workflow_version = workflow_version + 1 WHERE id = ?"
    )
    .bind(status, nowIso(), id)
    .run();
  return (res.meta?.changes ?? 0) > 0;
}

export async function updateLeadNotesById(id: string, notes: string): Promise<boolean> {
  const db = requireD1();
  if (notes.length > 10000) throw new DbConstraintError("23514", "Notes too long");
  const res = await db
    .prepare(
      "UPDATE leads SET notes = ?, updated_at = ?, workflow_version = workflow_version + 1 WHERE id = ?"
    )
    .bind(notes, nowIso(), id)
    .run();
  return (res.meta?.changes ?? 0) > 0;
}

export async function deleteLeadById(id: string): Promise<boolean> {
  const db = requireD1();
  const res = await db.prepare("DELETE FROM leads WHERE id = ?").bind(id).run();
  return (res.meta?.changes ?? 0) > 0;
}

// ============================================================================
// CHAT SESSIONS
// ============================================================================

function mapChatSession(row: Record<string, unknown>): ChatSession {
  return {
    id: String(row.id),
    session_id: String(row.session_id),
    messages: parseJsonField<ChatMessage[]>(row.messages, []),
    message_count: Number(row.message_count ?? 0),
    lead_email: row.lead_email ? String(row.lead_email) : null,
    lead_company: row.lead_company ? String(row.lead_company) : null,
    lead_phone: row.lead_phone ? String(row.lead_phone) : null,
    lead_interest: row.lead_interest ? String(row.lead_interest) : null,
    created_at: String(row.created_at || ""),
    updated_at: String(row.updated_at || ""),
  };
}

export async function listChatSessions(options?: {
  limit?: number;
  offset?: number;
}): Promise<{ sessions: ChatSession[]; total: number }> {
  const db = requireD1();
  const limitSql =
    options?.limit !== undefined
      ? `LIMIT ${Math.max(1, Math.min(200, options.limit))} OFFSET ${Math.max(0, options.offset ?? 0)}`
      : "";
  const [countRow, res] = await Promise.all([
    db.prepare("SELECT COUNT(*) AS cnt FROM chat_sessions").first<{ cnt: number }>(),
    db
      .prepare(`SELECT * FROM chat_sessions ORDER BY updated_at DESC ${limitSql}`)
      .all<Record<string, unknown>>(),
  ]);
  return {
    sessions: (res.results ?? []).map(mapChatSession),
    total: Number(countRow?.cnt ?? 0),
  };
}

export async function getChatSessionBySessionId(sessionId: string): Promise<ChatSession | null> {
  const db = requireD1();
  const row = await db
    .prepare("SELECT * FROM chat_sessions WHERE session_id = ? LIMIT 1")
    .bind(sessionId)
    .first<Record<string, unknown>>();
  return row ? mapChatSession(row) : null;
}

export async function deleteChatSessionById(id: string): Promise<boolean> {
  const db = requireD1();
  const res = await db.prepare("DELETE FROM chat_sessions WHERE id = ?").bind(id).run();
  return (res.meta?.changes ?? 0) > 0;
}
