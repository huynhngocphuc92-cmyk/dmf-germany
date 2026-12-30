import "server-only";
import { workerBindings } from "@/lib/cloudflare/services";
import { previewBackendAllowed } from "@/lib/env/backend";

export interface D1MetaLike {
  changes?: number;
  last_row_id?: number;
}

export interface D1ResultLike<T = Record<string, unknown>> {
  results?: T[];
  success: boolean;
  meta?: D1MetaLike;
}

export interface D1PreparedStatementLike {
  bind(...values: unknown[]): D1PreparedStatementLike;
  first<T = Record<string, unknown>>(colName?: string): Promise<T | null>;
  all<T = Record<string, unknown>>(): Promise<D1ResultLike<T>>;
  run(): Promise<D1ResultLike<unknown>>;
}

export interface D1DatabaseLike {
  prepare(query: string): D1PreparedStatementLike;
  batch<T = Record<string, unknown>>(
    statements: D1PreparedStatementLike[]
  ): Promise<D1ResultLike<T>[]>;
  exec(query: string): Promise<unknown>;
}

let testD1Override: D1DatabaseLike | null = null;

/** Test-only injection hook. Never called in application runtime. */
export function setTestD1(db: D1DatabaseLike | null) {
  testD1Override = db;
}

export function getD1(): D1DatabaseLike | null {
  if (testD1Override) return testD1Override;
  if (!previewBackendAllowed()) return null;
  const binding = workerBindings()?.DMF_DB;
  return (binding as unknown as D1DatabaseLike | undefined) ?? null;
}

export function isD1Configured(): boolean {
  return Boolean(getD1());
}

export function requireD1(): D1DatabaseLike {
  if (!previewBackendAllowed()) {
    throw new Error("Preview deployments cannot access the production D1 database");
  }
  const db = getD1();
  if (!db) {
    throw new Error("Cloudflare D1 binding DMF_DB is unavailable");
  }
  return db;
}

export function nowIso(): string {
  return new Date().toISOString();
}

export function todayBerlinIso(): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Berlin" }).format(new Date());
}

export function todayUtcIso(): string {
  return new Date().toISOString().slice(0, 10);
}

export function newUuid(): string {
  return crypto.randomUUID();
}

export function toBool(value: unknown): boolean {
  return value === true || value === 1 || value === "1";
}

export function toIntBool(value: unknown): 0 | 1 {
  return value === true || value === 1 || value === "1" ? 1 : 0;
}

export function parseJsonField<T>(raw: unknown, fallback: T): T {
  if (raw === null || raw === undefined) return fallback;
  if (typeof raw !== "string") return raw as T;
  if (!raw.trim()) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export async function sha256Hex(input: string): Promise<string> {
  const data = new TextEncoder().encode(input);
  const digest = await crypto.subtle.digest("SHA-256", data);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

export async function hmacSha256Hex(secret: string, message: string): Promise<string> {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    enc.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const sig = await crypto.subtle.sign("HMAC", key, enc.encode(message));
  return Array.from(new Uint8Array(sig))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

export function timingSafeEqualHex(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

export class DbConstraintError extends Error {
  constructor(
    public readonly code: "22023" | "23505" | "23514" | "42501" | "P0002",
    message: string
  ) {
    super(message);
    this.name = "DbConstraintError";
  }
}
