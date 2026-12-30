import { afterAll, beforeAll, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
import { createTestD1 } from "./helpers/d1-test";
import { setTestD1 } from "@/lib/db/d1";
import {
  createStudentInviteCode,
  ensureStudentProfile,
  getStudentProfileByUserId,
  redeemStudentInviteCode,
  updateStudentProfileRecord,
} from "@/lib/db/student-portal";

let handle: ReturnType<typeof createTestD1>;
const adminId = "00000000-0000-4000-8000-000000000001";
const studentA = "00000000-0000-4000-8000-000000000010";
const studentB = "00000000-0000-4000-8000-000000000011";

beforeAll(() => {
  handle = createTestD1();
  setTestD1(handle.d1);
  const now = new Date().toISOString();
  handle.rawDb
    .prepare(
      "INSERT INTO users (id, email, role, account_type, is_anonymous, email_confirmed_at) VALUES (?, ?, 'admin', 'admin', 0, ?)"
    )
    .run(adminId, "admin@dmf-talents.de", now);
  handle.rawDb
    .prepare(
      "INSERT INTO users (id, email, role, account_type, is_anonymous, email_confirmed_at) VALUES (?, ?, 'user', 'student', 0, ?)"
    )
    .run(studentA, "a@example.invalid", now);
  handle.rawDb
    .prepare(
      "INSERT INTO users (id, email, role, account_type, is_anonymous, email_confirmed_at) VALUES (?, ?, 'user', 'student', 0, ?)"
    )
    .run(studentB, "b@example.invalid", now);
});

afterAll(() => {
  setTestD1(null);
  handle?.close();
});

it("prevents students from forging ai_enabled or editing another student's profile", async () => {
  const profileA = await ensureStudentProfile({ userId: studentA, email: "a@example.invalid" });
  const updated = await updateStudentProfileRecord({
    profileId: profileA.id,
    ownerUserId: studentA,
    isAdmin: false,
    patch: {
      full_name: "Nguyen Van A",
      ai_enabled: true,
      invite_code_used: "FAKE-CODE",
      sync_status: "approved",
      admin_feedback: "Self approved",
    },
  });
  expect(updated?.full_name).toBe("Nguyen Van A");
  expect(updated?.ai_enabled).toBe(false);
  expect(updated?.invite_code_used).toBeNull();
  expect(updated?.sync_status).toBe("draft");
  expect(updated?.admin_feedback).toBeNull();

  // Cross-student update must be denied
  const stolen = await updateStudentProfileRecord({
    profileId: profileA.id,
    ownerUserId: studentB,
    isAdmin: false,
    patch: { full_name: "Tampered" },
  });
  expect(stolen).toBeNull();
});

it("atomically caps invite code redemptions at max_uses", async () => {
  await createStudentInviteCode({
    code: "DMF-SINGLE",
    description: "One seat only",
    program_track: "azubi",
    max_uses: 1,
    created_by: adminId,
  });

  const first = await redeemStudentInviteCode(studentA, "dmf-single", false);
  expect(first.success).toBe(true);
  expect(first.code).toBe("DMF-SINGLE");

  const profileA = await getStudentProfileByUserId(studentA);
  expect(profileA?.ai_enabled).toBe(true);
  expect(profileA?.invite_code_used).toBe("DMF-SINGLE");

  const second = await redeemStudentInviteCode(studentB, "DMF-SINGLE", false);
  expect(second.success).toBe(false);

  const profileB = await getStudentProfileByUserId(studentB);
  expect(profileB?.ai_enabled).toBe(false);
});
