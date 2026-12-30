export type AppUserRole = "user" | "admin";
export type AppAccountType = "admin" | "student" | "employer";

export interface AppUser {
  id: string;
  email: string;
  role: AppUserRole;
  account_type: AppAccountType;
  is_anonymous: boolean;
  email_confirmed_at: string | null;
  app_metadata: { role: AppUserRole };
  user_metadata: Record<string, unknown>;
  created_at: string;
}

export interface UserRow {
  id: string;
  email: string;
  password_hash: string | null;
  role: AppUserRole;
  account_type: AppAccountType;
  is_anonymous: number;
  email_confirmed_at: string | null;
  user_metadata: string;
  last_sign_in_at: string | null;
  created_at: string;
  updated_at: string;
}
