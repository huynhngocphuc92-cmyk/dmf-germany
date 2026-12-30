-- Cloudflare D1 (SQLite) initial schema for dmf-talents.de
-- Migrated from Supabase PostgreSQL (iihprcuhmilmymlbktpy) with full parity.
-- Enforce foreign keys at connection/migration time where applicable.
PRAGMA foreign_keys = ON;

-- ============================================================================
-- 1. AUTH TABLES (Replaces Supabase Auth)
-- ============================================================================

CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE COLLATE NOCASE,
  password_hash TEXT,
  role TEXT NOT NULL DEFAULT 'user' CHECK (role IN ('user', 'admin')),
  account_type TEXT NOT NULL DEFAULT 'student' CHECK (account_type IN ('admin', 'student', 'employer')),
  is_anonymous INTEGER NOT NULL DEFAULT 0 CHECK (is_anonymous IN (0, 1)),
  email_confirmed_at TEXT,
  user_metadata TEXT NOT NULL DEFAULT '{}',
  last_sign_in_at TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE TABLE IF NOT EXISTS auth_sessions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  last_seen_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE INDEX IF NOT EXISTS auth_sessions_user_id_idx ON auth_sessions(user_id);
CREATE INDEX IF NOT EXISTS auth_sessions_expires_at_idx ON auth_sessions(expires_at);

CREATE TABLE IF NOT EXISTS auth_tokens (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  token_type TEXT NOT NULL CHECK (token_type IN ('email_confirm', 'password_reset')),
  expires_at TEXT NOT NULL,
  used_at TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE INDEX IF NOT EXISTS auth_tokens_user_type_idx ON auth_tokens(user_id, token_type);

-- ============================================================================
-- 2. CANDIDATES (B2B Public & Admin Pool)
-- ============================================================================

CREATE TABLE IF NOT EXISTS candidates (
  id TEXT PRIMARY KEY,
  full_name TEXT NOT NULL,
  profession TEXT NOT NULL,
  experience_years INTEGER DEFAULT 0,
  german_level TEXT DEFAULT 'A2',
  avatar_url TEXT,
  visa_status INTEGER NOT NULL DEFAULT 0 CHECK (visa_status IN (0, 1)),
  is_featured INTEGER NOT NULL DEFAULT 0 CHECK (is_featured IN (0, 1)),
  created_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  email TEXT,
  phone TEXT,
  date_of_birth TEXT,
  category TEXT,
  notes TEXT,
  updated_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  video_url TEXT,
  publication_status TEXT NOT NULL DEFAULT 'draft' CHECK (publication_status IN ('draft', 'published')),
  publication_valid_until TEXT,
  publication_consent_note TEXT,
  publication_reviewed_at TEXT,
  publication_reviewed_by TEXT,
  CONSTRAINT candidate_publication_review_required CHECK (
    publication_status <> 'published' OR (
      publication_valid_until IS NOT NULL
      AND publication_reviewed_at IS NOT NULL
      AND publication_reviewed_by IS NOT NULL
      AND length(trim(coalesce(publication_consent_note, ''))) BETWEEN 10 AND 1000
      AND length(trim(coalesce(profession, ''))) > 1
    )
  )
);

CREATE INDEX IF NOT EXISTS candidates_pub_idx ON candidates(publication_status, publication_valid_until);
CREATE INDEX IF NOT EXISTS candidates_created_at_idx ON candidates(created_at DESC);

-- ============================================================================
-- 3. INQUIRIES, LEADS, RELIABLE INTAKE & NOTIFICATIONS
-- ============================================================================

CREATE TABLE IF NOT EXISTS inquiries (
  id TEXT PRIMARY KEY,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  email TEXT,
  phone TEXT,
  message TEXT,
  status TEXT DEFAULT 'new',
  type TEXT,
  client_name TEXT,
  company TEXT,
  candidate_id TEXT,
  candidate_code TEXT,
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  request_purpose TEXT CHECK (request_purpose IS NULL OR request_purpose = 'hiring'),
  service TEXT CHECK (service IS NULL OR service IN ('skilled', 'azubi', 'seasonal', 'unsure')),
  headcount INTEGER CHECK (headcount IS NULL OR (headcount BETWEEN 1 AND 1000)),
  work_location TEXT CHECK (work_location IS NULL OR length(work_location) <= 200),
  start_window TEXT CHECK (start_window IS NULL OR length(start_window) <= 200),
  source_path TEXT CHECK (source_path IS NULL OR length(source_path) <= 300),
  campaign TEXT NOT NULL DEFAULT '{}',
  assigned_to TEXT REFERENCES users(id) ON DELETE SET NULL,
  follow_up_on TEXT,
  next_action TEXT CHECK (next_action IS NULL OR length(next_action) <= 500),
  notes TEXT,
  workflow_version INTEGER NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS inquiries_created_at_idx ON inquiries(created_at DESC);
CREATE INDEX IF NOT EXISTS inquiries_follow_up_idx ON inquiries(follow_up_on) WHERE follow_up_on IS NOT NULL;
CREATE INDEX IF NOT EXISTS inquiries_assigned_idx ON inquiries(assigned_to);
CREATE INDEX IF NOT EXISTS inquiries_email_idx ON inquiries(lower(email));

CREATE TABLE IF NOT EXISTS leads (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL,
  company TEXT,
  phone TEXT,
  interest TEXT,
  session_id TEXT,
  source TEXT DEFAULT 'website',
  status TEXT DEFAULT 'new',
  notes TEXT,
  created_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  source_path TEXT CHECK (source_path IS NULL OR length(source_path) <= 300),
  campaign TEXT NOT NULL DEFAULT '{}',
  assigned_to TEXT REFERENCES users(id) ON DELETE SET NULL,
  follow_up_on TEXT,
  next_action TEXT CHECK (next_action IS NULL OR length(next_action) <= 500),
  workflow_version INTEGER NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS leads_created_at_idx ON leads(created_at DESC);
CREATE INDEX IF NOT EXISTS leads_status_idx ON leads(status);
CREATE INDEX IF NOT EXISTS leads_follow_up_idx ON leads(follow_up_on) WHERE follow_up_on IS NOT NULL;
CREATE INDEX IF NOT EXISTS leads_assigned_idx ON leads(assigned_to);

CREATE TABLE IF NOT EXISTS intake_submissions (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('contact', 'profile', 'lead')),
  payload TEXT NOT NULL,
  payload_hash TEXT NOT NULL,
  record_id TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE INDEX IF NOT EXISTS intake_record_idx ON intake_submissions(record_id, kind);

CREATE TABLE IF NOT EXISTS notification_deliveries (
  id TEXT PRIMARY KEY,
  submission_id TEXT NOT NULL REFERENCES intake_submissions(id) ON DELETE CASCADE,
  channel TEXT NOT NULL CHECK (channel IN ('email', 'telegram', 'auto_reply')),
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'sending', 'sent', 'failed', 'skipped')),
  attempts INTEGER NOT NULL DEFAULT 0,
  attempt_token TEXT,
  lease_until TEXT,
  last_error TEXT,
  sent_at TEXT,
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  next_attempt_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (submission_id, channel)
);

CREATE INDEX IF NOT EXISTS notification_delivery_pending ON notification_deliveries(status, updated_at);
CREATE INDEX IF NOT EXISTS notification_delivery_due ON notification_deliveries(next_attempt_at)
  WHERE status IN ('pending', 'failed', 'sending') AND attempts < 5;

CREATE TABLE IF NOT EXISTS intake_rate_limits (
  key TEXT PRIMARY KEY,
  count INTEGER NOT NULL,
  expires_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS intake_rate_limit_expiry ON intake_rate_limits(expires_at);

-- ============================================================================
-- 4. CHATBOT SESSIONS
-- ============================================================================

CREATE TABLE IF NOT EXISTS chat_sessions (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL UNIQUE,
  messages TEXT DEFAULT '[]',
  message_count INTEGER DEFAULT 0,
  lead_email TEXT,
  lead_company TEXT,
  lead_phone TEXT,
  lead_interest TEXT,
  created_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  owner_token_hash TEXT
);

CREATE INDEX IF NOT EXISTS chat_sessions_updated_at_idx ON chat_sessions(updated_at DESC);

-- ============================================================================
-- 5. BLOG POSTS & SLUG REDIRECTS
-- ============================================================================

CREATE TABLE IF NOT EXISTS posts (
  id TEXT PRIMARY KEY,
  created_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  title TEXT NOT NULL,
  slug TEXT NOT NULL UNIQUE,
  excerpt TEXT,
  content TEXT,
  cover_image TEXT,
  status TEXT DEFAULT 'draft',
  published_at TEXT,
  author_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  meta_title TEXT,
  meta_description TEXT
);

CREATE INDEX IF NOT EXISTS posts_status_published_idx ON posts(status, published_at DESC);

CREATE TABLE IF NOT EXISTS post_slug_redirects (
  slug TEXT PRIMARY KEY,
  post_id TEXT NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE INDEX IF NOT EXISTS post_slug_redirects_post_id_idx ON post_slug_redirects(post_id);

-- ============================================================================
-- 6. SITE THEME / ASSETS / CONFIG
-- ============================================================================

CREATE TABLE IF NOT EXISTS site_assets (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  label TEXT,
  description TEXT,
  asset_type TEXT DEFAULT 'image',
  section TEXT DEFAULT 'general',
  updated_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE TABLE IF NOT EXISTS site_config (
  key TEXT PRIMARY KEY,
  image_url TEXT,
  label TEXT NOT NULL,
  description TEXT,
  section TEXT NOT NULL DEFAULT 'general',
  created_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

-- ============================================================================
-- 7. STUDENT PORTAL TABLES
-- ============================================================================

CREATE TABLE IF NOT EXISTS student_invite_codes (
  id TEXT PRIMARY KEY,
  code TEXT NOT NULL UNIQUE CHECK (length(trim(code)) BETWEEN 4 AND 40),
  description TEXT,
  program_track TEXT CHECK (program_track IS NULL OR program_track IN ('azubi', 'skilled', 'studium', 'seasonal')),
  max_uses INTEGER NOT NULL DEFAULT 1 CHECK (max_uses >= 1),
  used_count INTEGER NOT NULL DEFAULT 0 CHECK (used_count >= 0),
  is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
  expires_at TEXT,
  created_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE TABLE IF NOT EXISTS student_profiles (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
  candidate_id TEXT REFERENCES candidates(id) ON DELETE SET NULL,
  program_track TEXT NOT NULL DEFAULT 'azubi' CHECK (program_track IN ('azubi', 'skilled', 'studium', 'seasonal')),
  ai_enabled INTEGER NOT NULL DEFAULT 0 CHECK (ai_enabled IN (0, 1)),
  invite_code_used TEXT,
  full_name TEXT NOT NULL DEFAULT '',
  given_name TEXT NOT NULL DEFAULT '',
  family_name TEXT NOT NULL DEFAULT '',
  email TEXT NOT NULL DEFAULT '',
  phone TEXT NOT NULL DEFAULT '',
  date_of_birth TEXT,
  place_of_birth TEXT NOT NULL DEFAULT '',
  nationality TEXT NOT NULL DEFAULT 'Vietnamesisch',
  marital_status TEXT NOT NULL DEFAULT 'Ledig',
  passport_number TEXT NOT NULL DEFAULT '',
  passport_expiry TEXT,
  address_street TEXT NOT NULL DEFAULT '',
  address_city TEXT NOT NULL DEFAULT '',
  address_country TEXT NOT NULL DEFAULT 'Vietnam',
  avatar_url TEXT,
  target_profession TEXT NOT NULL DEFAULT '',
  experience_years INTEGER NOT NULL DEFAULT 0 CHECK (experience_years BETWEEN 0 AND 50),
  german_level TEXT NOT NULL DEFAULT 'A1' CHECK (german_level IN ('A1', 'A2', 'B1', 'B2', 'C1', 'C2')),
  education_history TEXT NOT NULL DEFAULT '[]',
  work_experience TEXT NOT NULL DEFAULT '[]',
  language_skills TEXT NOT NULL DEFAULT '[]',
  special_skills TEXT NOT NULL DEFAULT '{}',
  video_url TEXT,
  interview_script_de TEXT NOT NULL DEFAULT '',
  interview_qa TEXT NOT NULL DEFAULT '[]',
  signature_data_url TEXT,
  signature_place TEXT NOT NULL DEFAULT 'Ho-Chi-Minh-Stadt',
  signature_updated_at TEXT,
  dsgvo_consent_accepted INTEGER NOT NULL DEFAULT 0 CHECK (dsgvo_consent_accepted IN (0, 1)),
  dsgvo_consent_signed_at TEXT,
  vollmacht_accepted INTEGER NOT NULL DEFAULT 0 CHECK (vollmacht_accepted IN (0, 1)),
  vollmacht_signed_at TEXT,
  vollmacht_employer_name TEXT NOT NULL DEFAULT '',
  sync_status TEXT NOT NULL DEFAULT 'draft' CHECK (sync_status IN ('draft', 'submitted', 'approved', 'needs_revision')),
  admin_feedback TEXT,
  last_synced_at TEXT,
  last_synced_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE INDEX IF NOT EXISTS student_profiles_user_id_idx ON student_profiles(user_id);
CREATE INDEX IF NOT EXISTS student_profiles_candidate_id_idx ON student_profiles(candidate_id);
CREATE INDEX IF NOT EXISTS student_profiles_email_idx ON student_profiles(lower(email));

CREATE TABLE IF NOT EXISTS student_documents (
  id TEXT PRIMARY KEY,
  student_profile_id TEXT NOT NULL REFERENCES student_profiles(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  doc_type TEXT NOT NULL,
  variant TEXT NOT NULL DEFAULT 'original' CHECK (variant IN ('original', 'certified_translation')),
  file_name TEXT NOT NULL,
  file_path TEXT NOT NULL,
  file_url TEXT,
  file_size INTEGER NOT NULL DEFAULT 0,
  mime_type TEXT NOT NULL DEFAULT 'application/pdf',
  ocr_data TEXT,
  ocr_checked_at TEXT,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'verified', 'rejected')),
  reviewer_note TEXT,
  reviewed_at TEXT,
  reviewed_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (student_profile_id, doc_type, variant)
);

CREATE INDEX IF NOT EXISTS student_documents_profile_idx ON student_documents(student_profile_id);

CREATE TABLE IF NOT EXISTS student_motivation_letters (
  id TEXT PRIMARY KEY,
  student_profile_id TEXT NOT NULL REFERENCES student_profiles(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title TEXT NOT NULL DEFAULT 'Motivationsschreiben (Standard)',
  is_primary INTEGER NOT NULL DEFAULT 0 CHECK (is_primary IN (0, 1)),
  target_company_name TEXT NOT NULL DEFAULT '',
  target_company_address TEXT NOT NULL DEFAULT '',
  target_city TEXT NOT NULL DEFAULT '',
  target_contact_person TEXT NOT NULL DEFAULT '',
  target_position_de TEXT NOT NULL DEFAULT '',
  prompt_answers TEXT NOT NULL DEFAULT '{}',
  subject_de TEXT NOT NULL DEFAULT '',
  salutation_de TEXT NOT NULL DEFAULT 'Sehr geehrte Damen und Herren,',
  body_de TEXT NOT NULL DEFAULT '',
  closing_de TEXT NOT NULL DEFAULT 'Mit freundlichen Grüßen',
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE INDEX IF NOT EXISTS student_motivation_letters_profile_idx ON student_motivation_letters(student_profile_id);

-- ============================================================================
-- 8. UNIFIED REQUEST INBOX VIEW
-- ============================================================================

DROP VIEW IF EXISTS dmf_request_inbox;
CREATE VIEW dmf_request_inbox AS
SELECT
  inbox.*,
  COALESCE(
    (
      SELECT s.id
      FROM intake_submissions s
      WHERE s.record_id = inbox.id
        AND (
          (inbox.source = 'lead' AND s.kind = 'lead')
          OR (inbox.source = 'inquiry' AND s.kind IN ('contact', 'profile'))
        )
      ORDER BY s.created_at ASC, s.id ASC
      LIMIT 1
    ),
    inbox.id
  ) AS reference,
  trim(
    COALESCE(inbox.contact_name, '') || ' ' ||
    COALESCE(inbox.email, '') || ' ' ||
    COALESCE(inbox.company, '') || ' ' ||
    COALESCE(inbox.candidate_code, '') || ' ' ||
    COALESCE(inbox.id, '') || ' ' ||
    COALESCE(
      (
        SELECT s.id
        FROM intake_submissions s
        WHERE s.record_id = inbox.id
          AND (
            (inbox.source = 'lead' AND s.kind = 'lead')
            OR (inbox.source = 'inquiry' AND s.kind IN ('contact', 'profile'))
          )
        ORDER BY s.created_at ASC, s.id ASC
        LIMIT 1
      ),
      ''
    )
  ) AS search_text
FROM (
  SELECT
    id,
    'inquiry' AS source,
    COALESCE(request_purpose, type, 'contact') AS kind,
    client_name AS contact_name,
    email,
    phone,
    company,
    message,
    status,
    CASE status
      WHEN 'new' THEN 'new'
      WHEN 'completed' THEN 'closed'
      ELSE 'active'
    END AS stage,
    candidate_id,
    candidate_code,
    service,
    headcount,
    work_location,
    start_window,
    source_path,
    campaign,
    assigned_to,
    follow_up_on,
    next_action,
    notes,
    workflow_version,
    created_at,
    updated_at
  FROM inquiries
  UNION ALL
  SELECT
    id,
    'lead' AS source,
    'lead' AS kind,
    NULL AS contact_name,
    email,
    phone,
    company,
    interest AS message,
    status,
    CASE status
      WHEN 'new' THEN 'new'
      WHEN 'converted' THEN 'closed'
      WHEN 'lost' THEN 'closed'
      ELSE 'active'
    END AS stage,
    NULL AS candidate_id,
    NULL AS candidate_code,
    NULL AS service,
    NULL AS headcount,
    NULL AS work_location,
    NULL AS start_window,
    source_path,
    campaign,
    assigned_to,
    follow_up_on,
    next_action,
    notes,
    workflow_version,
    created_at,
    updated_at
  FROM leads
) inbox;
