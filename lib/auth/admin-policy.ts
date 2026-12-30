import type { AppUser } from "./types";

/** Accept only server-controlled membership from a verified D1 session user. */
export function isAdminUser(user: AppUser | null | undefined): user is AppUser {
  if (!user || user.is_anonymous) return false;
  return user.app_metadata?.role === "admin" || user.role === "admin";
}
