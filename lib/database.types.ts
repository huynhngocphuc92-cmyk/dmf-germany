/**
 * Cloudflare D1 Database Types
 *
 * Centralized types for tables stored in Cloudflare D1 (dmf-talents-db).
 * Schema source of truth: migrations/d1/0001_initial_schema.sql
 */

export type {
  Candidate,
  CandidateFormData,
  CandidateCategory,
  CandidatePoolStage,
  CandidateStatus,
  GermanLevel,
} from "@/app/admin/candidates/types";

export type { Post, PostFormData, PostStatus } from "@/app/admin/posts/types";

export type { Inquiry, InquiryStatus, InquiryType } from "@/app/admin/requests/types";

export type {
  ProgramTrack,
  PortalSyncStatus,
  DocumentVariant,
  DocumentVerificationStatus,
  DocumentTypeKey,
  StudentProfile,
  StudentDocument,
  StudentMotivationLetter,
  StudentInviteCode,
} from "@/lib/portal/types";

export interface SiteConfig {
  key: string;
  image_url: string | null;
  label: string;
  description: string | null;
  section: string;
  created_at: string;
  updated_at: string;
}

export interface SiteAsset {
  key: string;
  value: string;
  label: string | null;
  description: string | null;
  asset_type: string;
  section: string;
  updated_at: string;
}

export type DatabaseTables =
  | "users"
  | "auth_sessions"
  | "auth_tokens"
  | "candidates"
  | "posts"
  | "post_slug_redirects"
  | "inquiries"
  | "leads"
  | "intake_submissions"
  | "notification_deliveries"
  | "intake_rate_limits"
  | "chat_sessions"
  | "site_config"
  | "site_assets"
  | "student_invite_codes"
  | "student_profiles"
  | "student_documents"
  | "student_motivation_letters";

export interface DatabaseResponse<T> {
  data: T | null;
  error: Error | null;
}

export interface PaginatedResponse<T> {
  data: T[];
  count: number;
  page: number;
  pageSize: number;
  totalPages: number;
}
