import "server-only";
import { requireD1 } from "@/lib/db/d1";
import { previewBackendAllowed } from "@/lib/env/backend";
import { isAdminUser } from "./admin-policy";
import { getSessionUser } from "./session";

export class AdminAuthorizationError extends Error {
  constructor(public readonly status: 401 | 403) {
    super(status === 401 ? "Authentication required" : "Administrator access required");
    this.name = "AdminAuthorizationError";
  }
}

export async function requireAdmin() {
  const user = await getSessionUser();
  if (!user) throw new AdminAuthorizationError(401);
  if (!previewBackendAllowed()) throw new AdminAuthorizationError(403);
  if (!isAdminUser(user)) throw new AdminAuthorizationError(403);
  return { user, db: requireD1() };
}
