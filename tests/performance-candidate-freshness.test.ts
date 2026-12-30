import { afterAll, afterEach, beforeAll, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
import { createTestD1 } from "./helpers/d1-test";
import { setTestD1 } from "@/lib/db/d1";
import { getHomepageFeaturedCandidates } from "@/lib/db/candidates";

let handle: ReturnType<typeof createTestD1>;

beforeAll(() => {
  handle = createTestD1();
  setTestD1(handle.d1);
});

afterEach(() => vi.useRealTimers());
afterAll(() => {
  setTestD1(null);
  handle?.close();
});

it("rechecks withdrawals and the current expiry cutoff on each homepage read", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-10-30T12:00:00Z"));
  handle.rawDb
    .prepare(
      `INSERT INTO candidates (
        id, full_name, profession, category, german_level, experience_years,
        visa_status, is_featured, publication_status, publication_valid_until,
        publication_consent_note, publication_reviewed_at, publication_reviewed_by
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      "public-fixture",
      "Nguyen Minh",
      "Elektriker",
      "skilled",
      "B1",
      3,
      1,
      1,
      "published",
      "2026-10-30",
      "Signed DSGVO consent documented.",
      "2026-10-01T00:00:00Z",
      "00000000-0000-4000-8000-000000000001"
    );

  expect((await getHomepageFeaturedCandidates()).data).toHaveLength(1);
  handle.rawDb
    .prepare("UPDATE candidates SET publication_status = 'draft' WHERE id = 'public-fixture'")
    .run();
  expect((await getHomepageFeaturedCandidates()).data).toEqual([]);
  handle.rawDb
    .prepare("UPDATE candidates SET publication_status = 'published' WHERE id = 'public-fixture'")
    .run();
  vi.setSystemTime(new Date("2026-10-31T00:01:00Z"));
  expect((await getHomepageFeaturedCandidates()).data).toEqual([]);
});
