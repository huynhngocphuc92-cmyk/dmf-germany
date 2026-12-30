import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { D1DatabaseLike, D1PreparedStatementLike, D1ResultLike } from "@/lib/db/d1";
import type {
  R2BucketLike,
  R2HttpMetadataLike,
  R2ObjectBodyLike,
  R2ObjectLike,
  R2RangeLike,
} from "@/lib/portal/storage";

type SQLParam = string | number | bigint | Uint8Array | null;

function normalizeParam(value: unknown): SQLParam {
  if (value === undefined || value === null) return null;
  if (typeof value === "boolean") return value ? 1 : 0;
  if (typeof value === "string" || typeof value === "number" || typeof value === "bigint") {
    return value;
  }
  if (value instanceof Uint8Array) return value;
  return JSON.stringify(value);
}

class SqliteD1PreparedStatement implements D1PreparedStatementLike {
  private params: SQLParam[] = [];

  constructor(
    private readonly db: DatabaseSync,
    private readonly sql: string
  ) {}

  bind(...values: unknown[]): D1PreparedStatementLike {
    const next = new SqliteD1PreparedStatement(this.db, this.sql);
    next.params = values.map(normalizeParam);
    return next;
  }

  private execStatement(): D1ResultLike<Record<string, unknown>> {
    const stmt = this.db.prepare(this.sql);
    const trimmed = this.sql.trim().toUpperCase();
    const returnsRows =
      trimmed.startsWith("SELECT") ||
      trimmed.startsWith("WITH") ||
      trimmed.startsWith("PRAGMA") ||
      /\bRETURNING\b/.test(trimmed);

    if (returnsRows) {
      const rows = stmt.all(...this.params) as Record<string, unknown>[];
      return {
        results: rows,
        success: true,
        meta: { changes: 0, last_row_id: 0 },
      };
    }

    const res = stmt.run(...this.params);
    return {
      results: [],
      success: true,
      meta: {
        changes: Number(res.changes ?? 0),
        last_row_id: Number(res.lastInsertRowid ?? 0),
      },
    };
  }

  async first<T = Record<string, unknown>>(colName?: string): Promise<T | null> {
    const { results } = this.execStatement();
    if (!results?.length) return null;
    if (colName) return (results[0][colName] ?? null) as T | null;
    return results[0] as T;
  }

  async all<T = Record<string, unknown>>(): Promise<D1ResultLike<T>> {
    const res = this.execStatement();
    return { ...res, results: (res.results ?? []) as T[] };
  }

  async run(): Promise<D1ResultLike<unknown>> {
    return this.execStatement();
  }

  _runSync(): D1ResultLike<unknown> {
    return this.execStatement();
  }
}

export function createTestD1(options?: { applySchema?: boolean }): {
  d1: D1DatabaseLike;
  rawDb: DatabaseSync;
  close: () => void;
} {
  const rawDb = new DatabaseSync(":memory:");
  rawDb.exec("PRAGMA foreign_keys = ON;");

  if (options?.applySchema !== false) {
    const schemaPath = resolve(process.cwd(), "migrations/d1/0001_initial_schema.sql");
    rawDb.exec(readFileSync(schemaPath, "utf8"));
  }

  const d1: D1DatabaseLike = {
    prepare(query: string) {
      return new SqliteD1PreparedStatement(rawDb, query);
    },
    async batch<T = Record<string, unknown>>(statements: D1PreparedStatementLike[]) {
      rawDb.exec("BEGIN IMMEDIATE;");
      try {
        const out = statements.map((s) =>
          (s as SqliteD1PreparedStatement)._runSync()
        ) as D1ResultLike<T>[];
        rawDb.exec("COMMIT;");
        return out;
      } catch (err) {
        rawDb.exec("ROLLBACK;");
        throw err;
      }
    },
    async exec(query: string) {
      rawDb.exec(query);
      return { count: 1, duration: 0 };
    },
  };

  return {
    d1,
    rawDb,
    close: () => rawDb.close(),
  };
}

export function createTestR2Bucket(): {
  bucket: R2BucketLike;
  store: Map<string, { bytes: Uint8Array; contentType: string; cacheControl?: string }>;
} {
  const store = new Map<
    string,
    { bytes: Uint8Array; contentType: string; cacheControl?: string }
  >();

  const toBytes = async (body: unknown): Promise<Uint8Array> => {
    if (body instanceof Uint8Array) return new Uint8Array(body);
    if (body instanceof ArrayBuffer) return new Uint8Array(body);
    if (typeof body === "string") return new TextEncoder().encode(body);
    if (body instanceof Blob) return new Uint8Array(await body.arrayBuffer());
    return new Uint8Array();
  };

  const bucket: R2BucketLike = {
    async put(key: string, body: unknown, options?: { httpMetadata?: R2HttpMetadataLike }) {
      const bytes = await toBytes(body);
      const httpMeta: R2HttpMetadataLike = options?.httpMetadata ?? {};
      store.set(key, {
        bytes,
        contentType: httpMeta.contentType || "application/octet-stream",
        cacheControl: httpMeta.cacheControl,
      });
      return { key, size: bytes.byteLength, httpMetadata: httpMeta } as R2ObjectLike;
    },
    async head(key: string) {
      const item = store.get(key);
      if (!item) return null;
      return {
        key,
        size: item.bytes.byteLength,
        httpMetadata: { contentType: item.contentType, cacheControl: item.cacheControl },
      };
    },
    async get(key: string, options?: { range?: R2RangeLike }) {
      const item = store.get(key);
      if (!item) return null;
      let slice = item.bytes;
      let rangeInfo: R2RangeLike | undefined;
      if (options?.range && options.range.offset !== undefined) {
        const start = options.range.offset;
        const length = options.range.length ?? item.bytes.byteLength - start;
        slice = item.bytes.slice(start, start + length);
        rangeInfo = { offset: start, length: slice.byteLength };
      }
      const bodyObj: R2ObjectBodyLike = {
        key,
        size: item.bytes.byteLength,
        range: rangeInfo,
        httpMetadata: { contentType: item.contentType, cacheControl: item.cacheControl },
        body: new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(slice);
            controller.close();
          },
        }),
        async arrayBuffer() {
          return slice.buffer.slice(
            slice.byteOffset,
            slice.byteOffset + slice.byteLength
          ) as ArrayBuffer;
        },
      };
      return bodyObj;
    },
    async delete(key: string | string[]) {
      const keys = Array.isArray(key) ? key : [key];
      for (const k of keys) store.delete(k);
    },
  };

  return { bucket, store };
}
