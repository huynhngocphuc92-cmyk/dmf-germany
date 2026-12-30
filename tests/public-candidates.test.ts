import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { setTestD1, type D1DatabaseLike } from "@/lib/db/d1";
import {
  getFeaturedCandidates,
  getHomepageFeaturedCandidates,
  getPublicCandidates,
} from "@/lib/db/candidates";
import { toPublicCandidates } from "@/lib/candidates/public-profile";
import { DMF_POOL_PUBLIC_CANDIDATES } from "@/lib/candidates/dmf-pool-data";
import { createTestD1 } from "./helpers/d1-test";

const privateFields = {
  full_name: "PRIVATE_NAME_SENTINEL",
  email: "PRIVATE_EMAIL_SENTINEL",
  phone: "PRIVATE_PHONE_SENTINEL",
  date_of_birth: "PRIVATE_DOB_SENTINEL",
  notes: "PRIVATE_NOTES_SENTINEL",
};

let fixture: ReturnType<typeof createTestD1>;
let executedSql: string[] = [];

function seedCandidate(
  overrides: Partial<{
    id: string;
    category: string;
    profession: string;
    experience_years: number;
    german_level: string;
    visa_status: number;
    is_featured: number;
    publication_status: string;
    publication_valid_until: string | null;
  }> = {}
) {
  const row = {
    id: "fixture-public-id",
    category: "skilled",
    profession: "Elektriker",
    experience_years: 3,
    german_level: "B1",
    visa_status: 1,
    is_featured: 1,
    publication_status: "published",
    publication_valid_until: "2999-12-31",
    ...overrides,
  };
  const isPublished = row.publication_status === "published";
  fixture.rawDb
    .prepare(
      `INSERT INTO candidates (
        id, full_name, email, phone, date_of_birth, notes,
        category, profession, experience_years, german_level, visa_status,
        avatar_url, video_url, is_featured, publication_status, publication_valid_until,
        publication_consent_note, publication_reviewed_at, publication_reviewed_by,
        created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, ?, ?, ?, ?, ?, ?, '2026-09-01T00:00:00Z', '2026-09-01T00:00:00Z')`
    )
    .run(
      row.id,
      privateFields.full_name,
      privateFields.email,
      privateFields.phone,
      privateFields.date_of_birth,
      privateFields.notes,
      row.category,
      row.profession,
      row.experience_years,
      row.german_level,
      row.visa_status,
      row.is_featured,
      row.publication_status,
      row.publication_valid_until,
      isPublished ? "Fixture consent verified for public pool" : null,
      isPublished ? "2026-09-01T00:00:00Z" : null,
      isPublished ? "00000000-0000-4000-8000-000000000001" : null
    );
}

beforeEach(() => {
  executedSql = [];
  fixture = createTestD1();
  const wrapped: D1DatabaseLike = {
    prepare(sql: string) {
      executedSql.push(sql);
      return fixture.d1.prepare(sql);
    },
    batch: (stmts) => fixture.d1.batch(stmts),
    exec: (sql) => fixture.d1.exec(sql),
  };
  setTestD1(wrapped);
  seedCandidate();
  seedCandidate({ id: "unpublished-but-visa-ready", publication_status: "draft" });
});

afterEach(() => {
  setTestD1(null);
  fixture.close();
});

describe.each([
  ["homepage", getHomepageFeaturedCandidates],
  ["pool", getFeaturedCandidates],
  ["filtered pool", getPublicCandidates],
] as const)("%s publication boundary", (_name, getProfiles) => {
  it("returns only explicitly published profiles and strips private fields at runtime", async () => {
    const result = await getProfiles();
    expect(result.error).toBeNull();
    expect(result.data).toHaveLength(1);
    expect(result.data?.[0].id).toBe("fixture-public-id");
    const serialized = JSON.stringify(result);
    for (const sentinel of Object.values(privateFields)) {
      expect(serialized).not.toContain(sentinel);
    }
    expect(executedSql).toHaveLength(1);
    expect(executedSql[0]).not.toMatch(/SELECT\s+\*/i);
    expect(executedSql[0]).toContain("publication_status = 'published'");
  });

  it("does not broaden an empty query", async () => {
    fixture.rawDb.exec("DELETE FROM candidates");
    const result = await getProfiles();
    expect(result.data?.length ?? 0).toBe(0);
    expect(executedSql).toHaveLength(1);
  });

  it("does not broaden or leak errors on a failed query", async () => {
    const failing: D1DatabaseLike = {
      prepare(sql: string) {
        executedSql.push(sql);
        return {
          bind() {
            return this;
          },
          async first() {
            throw new Error("DB_PRIVATE_ERROR");
          },
          async all() {
            throw new Error("DB_PRIVATE_ERROR");
          },
          async run() {
            throw new Error("DB_PRIVATE_ERROR");
          },
        };
      },
      async batch() {
        throw new Error("DB_PRIVATE_ERROR");
      },
      async exec() {
        throw new Error("DB_PRIVATE_ERROR");
      },
    };
    setTestD1(failing);
    const result = await getProfiles();
    expect(result.data).toBeNull();
    expect(executedSql).toHaveLength(1);
    expect(JSON.stringify(result)).not.toContain("DB_PRIVATE_ERROR");
  });
});

it("preserves category and language filters", async () => {
  expect((await getPublicCandidates({ category: "azubi", germanLevel: "B2" })).data).toEqual([]);
  expect(executedSql[0]).toContain("category = ?");
  expect(executedSql[0]).toContain("german_level = ?");
});

it("separates featuring from publication for the public pool", async () => {
  fixture.rawDb.exec("DELETE FROM candidates");
  seedCandidate({ is_featured: 0 });
  expect((await getFeaturedCandidates()).data).toHaveLength(1);
});

it("only promotes featured profiles on the homepage", async () => {
  fixture.rawDb.exec("DELETE FROM candidates");
  seedCandidate({ is_featured: 0 });
  expect((await getHomepageFeaturedCandidates()).data).toEqual([]);
});

it("validates all 296 DMF Kandidaten-Pool profiles across 5 stages with avatars, videos, and dossiers", () => {
  const parsed = toPublicCandidates(DMF_POOL_PUBLIC_CANDIDATES);
  expect(parsed).toHaveLength(296);

  const stageCounts = parsed.reduce<Record<string, number>>((acc, c) => {
    const st = c.pool_stage || "unknown";
    acc[st] = (acc[st] || 0) + 1;
    return acc;
  }, {});

  expect(stageCounts).toEqual({
    interview_ready: 15,
    b1_b2_exam: 42,
    b_niveau: 76,
    a_niveau: 158,
    in_germany: 5,
  });

  const withAvatars = parsed.filter((c) => Boolean(c.avatar_url));
  const withVideos = parsed.filter((c) => Boolean(c.video_url));
  const withDocs = parsed.filter((c) => (c.documents?.length ?? 0) > 0);
  expect(withAvatars.length).toBeGreaterThanOrEqual(16);
  expect(withVideos.length).toBeGreaterThanOrEqual(5);
  expect(withDocs.length).toBeGreaterThanOrEqual(19);
});
