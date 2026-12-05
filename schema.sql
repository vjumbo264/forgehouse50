-- ForgeHouse 50 — Cloudflare D1 (SQLite) schema
-- Replaces every table Supabase would have held.
-- NOTE: D1 has no row-level security. ALL access scoping is enforced in the
-- Worker query layer. See ARCHITECTURE.md for the per-table access rules.

PRAGMA foreign_keys = ON;

-- ─── Auth & users ───────────────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS profiles (
  id              TEXT PRIMARY KEY,              -- uuid
  email           TEXT NOT NULL UNIQUE COLLATE NOCASE,
  password_hash   TEXT NOT NULL,                 -- PBKDF2-SHA256 via Web Crypto
  name            TEXT NOT NULL DEFAULT '',
  surname         TEXT NOT NULL DEFAULT '',             -- combined_fixes_v1 Issue 1: required at registration
  avatar_url      TEXT,
  avatar_id       TEXT,                          -- preset avatar id (app.js AVATARS); NULL = initial fallback
  role            TEXT NOT NULL DEFAULT 'member' CHECK (role IN ('member','admin')),
  email_verified  INTEGER NOT NULL DEFAULT 0,    -- boolean 0/1
  programme_start_date TEXT,                     -- per_user_calendar_and_quiz_v1: this user's Day-1 anchor (ISO date),
                                                 -- set at OTP verification; existing users backfilled to 2026-09-07
  is_smoke_test   INTEGER NOT NULL DEFAULT 0,    -- excluded from leaderboards, chat directory, counts, analytics
  created_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE IF NOT EXISTS otp_codes (
  id          TEXT PRIMARY KEY,
  user_id     TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  code        TEXT NOT NULL,                     -- 6 digits
  purpose     TEXT NOT NULL DEFAULT 'verify_email' CHECK (purpose IN ('verify_email','password_reset')),
  expires_at  TEXT NOT NULL,                     -- ISO-8601, 10 minutes from creation
  consumed_at TEXT,                              -- set when successfully used (one-time)
  attempts    INTEGER NOT NULL DEFAULT 0,        -- brute-force guard, max 5
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_otp_user_purpose ON otp_codes(user_id, purpose, created_at);

CREATE TABLE IF NOT EXISTS sessions (
  id          TEXT PRIMARY KEY,                  -- session token (random 32 bytes, hex)
  user_id     TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  expires_at  TEXT NOT NULL,                     -- rolling 30-day session
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  last_seen_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  user_agent  TEXT
);
CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);
CREATE INDEX IF NOT EXISTS idx_sessions_expiry ON sessions(expires_at);

-- ─── Programme calendar ─────────────────────────────────────────────────────

-- reading_days is the SHARED LEGACY reference calendar (start 2026-09-07).
-- As of per_user_calendar_and_quiz_v1 the REAL schedule is per-user (see
-- user_reading_days below); this table is kept as reference/provenance and
-- because reading_assignments / reading_progress still FK to day_number.
CREATE TABLE IF NOT EXISTS reading_days (
  day_number  INTEGER PRIMARY KEY CHECK (day_number BETWEEN 1 AND 50),
  date        TEXT NOT NULL UNIQUE,              -- ISO date; never a Tuesday or Friday
  label       TEXT NOT NULL DEFAULT ''
);

-- Per-user calendar (per_user_calendar_and_quiz_v1): (user, day_number) -> the
-- calendar date that reading day falls on for THAT user. Each user's Day 1 is
-- their own programme_start_date; Tuesdays & Fridays are skipped per-user.
-- Generated lazily by functions/lib/calendar.mjs (materialised on first
-- calendar read / at verification). Applied via migrations/per_user_calendar_v1.sql.
CREATE TABLE IF NOT EXISTS user_reading_days (
  user_id     TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  day_number  INTEGER NOT NULL CHECK (day_number BETWEEN 1 AND 50),
  date        TEXT NOT NULL,                     -- ISO date; never Tue/Fri for THIS user
  label       TEXT NOT NULL DEFAULT '',
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  PRIMARY KEY (user_id, day_number)
);
CREATE INDEX IF NOT EXISTS idx_urd_user_date ON user_reading_days(user_id, date);

CREATE TABLE IF NOT EXISTS reading_assignments (
  id             TEXT PRIMARY KEY,
  day_number     INTEGER NOT NULL REFERENCES reading_days(day_number) ON DELETE CASCADE,
  book           TEXT NOT NULL,                  -- e.g. 'Matthew'
  chapter_start  INTEGER NOT NULL,
  chapter_end    INTEGER NOT NULL,
  chapter_count  INTEGER NOT NULL,
  est_minutes    INTEGER NOT NULL DEFAULT 20,    -- estimated reading time
  UNIQUE (day_number, book, chapter_start)
);
CREATE INDEX IF NOT EXISTS idx_assignments_day ON reading_assignments(day_number);

-- ─── Per-user reading state ─────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS reading_progress (
  id             TEXT PRIMARY KEY,
  user_id        TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  day_number     INTEGER NOT NULL REFERENCES reading_days(day_number) ON DELETE CASCADE,
  completed      INTEGER NOT NULL DEFAULT 0,
  completed_at   TEXT,
  reading_seconds INTEGER NOT NULL DEFAULT 0,    -- accumulated time on the reading page
  chapters_read  INTEGER NOT NULL DEFAULT 0,
  created_at     TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at     TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE (user_id, day_number)
);
CREATE INDEX IF NOT EXISTS idx_progress_user ON reading_progress(user_id);

CREATE TABLE IF NOT EXISTS audio_progress (
  id             TEXT PRIMARY KEY,
  user_id        TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  day_number     INTEGER NOT NULL REFERENCES reading_days(day_number) ON DELETE CASCADE,
  completed      INTEGER NOT NULL DEFAULT 0,     -- audio session finished (+5 pts, once)
  seconds_listened INTEGER NOT NULL DEFAULT 0,
  created_at     TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE (user_id, day_number)
);

-- ─── Notes (PRIVATE — never cross-user, never admin-readable) ───────────────

CREATE TABLE IF NOT EXISTS notes (
  id           TEXT PRIMARY KEY,
  user_id      TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  note_type    TEXT NOT NULL CHECK (note_type IN ('observation','question','scripture_connection','application','prayer','insight')),
  body         TEXT NOT NULL,
  book         TEXT NOT NULL,
  chapter      INTEGER NOT NULL,
  verse        INTEGER,                          -- nullable
  day_number   INTEGER REFERENCES reading_days(day_number) ON DELETE SET NULL,
  created_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_notes_user ON notes(user_id, updated_at);
CREATE INDEX IF NOT EXISTS idx_notes_user_type ON notes(user_id, note_type);
CREATE INDEX IF NOT EXISTS idx_notes_user_day ON notes(user_id, day_number);

-- ─── Reading page state ─────────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS bookmarks (
  id          TEXT PRIMARY KEY,
  user_id     TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  book        TEXT NOT NULL,
  chapter     INTEGER NOT NULL,
  verse       INTEGER,
  day_number  INTEGER REFERENCES reading_days(day_number) ON DELETE SET NULL,
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE (user_id, book, chapter, verse)
);

CREATE TABLE IF NOT EXISTS highlights (
  id          TEXT PRIMARY KEY,
  user_id     TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  book        TEXT NOT NULL,
  chapter     INTEGER NOT NULL,
  verse_start INTEGER NOT NULL,
  verse_end   INTEGER NOT NULL,
  color       TEXT NOT NULL DEFAULT 'amber' CHECK (color IN ('amber','green','blue','rose')),
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE (user_id, book, chapter, verse_start, verse_end)
);
CREATE INDEX IF NOT EXISTS idx_highlights_user ON highlights(user_id);

-- ─── Points, badges, leaderboard ────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS points (
  id          TEXT PRIMARY KEY,
  user_id     TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  action      TEXT NOT NULL CHECK (action IN (
                'reading_completed',        -- +10
                'audio_completed',          -- +5
                'daily_streak',             -- +3
                'observation_saved',        -- +2
                'question_saved',           -- +2
                'community_shared',         -- +3 (future; accepted but unused until community ships)
                'weekly_target_completed',  -- +10
                'programme_completed',      -- +100
                'admin_adjustment',         -- +/- n, requires reason
                'quiz_score'                -- +0..5 proportional (score/total)x5; quiz_redesign_and_launch_wipe_v1
              )),
  points      INTEGER NOT NULL,
  day_number  INTEGER,                          -- context for idempotency
  idempotency_key TEXT NOT NULL,                -- e.g. 'reading_completed:u123:day7'
  reason      TEXT,                             -- required for admin_adjustment
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE (user_id, idempotency_key)             -- THE point-farming guard
);
CREATE INDEX IF NOT EXISTS idx_points_user ON points(user_id);

CREATE TABLE IF NOT EXISTS badges (
  id          TEXT PRIMARY KEY,                 -- slug, e.g. 'streak-7'
  name        TEXT NOT NULL,
  description TEXT NOT NULL,
  rule        TEXT NOT NULL                     -- machine-checkable rule key
);

CREATE TABLE IF NOT EXISTS user_badges (
  user_id     TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  badge_id    TEXT NOT NULL REFERENCES badges(id) ON DELETE CASCADE,
  awarded_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  PRIMARY KEY (user_id, badge_id)
);

-- Quiz attempts (quiz_redesign_and_launch_wipe_v1): at most ONE attempt per
-- user per reading day, EVER (enforced server-side at /api/quiz/submit AND by
-- the unique index below). The quiz is informational/scoring-only: it NEVER
-- gates day completion. `passed` is a repurposed informational flag (>= 67%
-- correct) with zero effect on completion status or point eligibility.
CREATE TABLE IF NOT EXISTS quiz_attempts (
  id          TEXT PRIMARY KEY,
  user_id     TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  day_number  INTEGER NOT NULL CHECK (day_number BETWEEN 1 AND 50),
  score       INTEGER NOT NULL,                  -- questions correct
  total       INTEGER NOT NULL,                  -- questions asked
  passed      INTEGER NOT NULL DEFAULT 0,
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_quiz_user_day ON quiz_attempts(user_id, day_number, created_at);
-- quiz_redesign_and_launch_wipe_v1: hard DB-level one-attempt guarantee
CREATE UNIQUE INDEX IF NOT EXISTS idx_quiz_one_attempt ON quiz_attempts(user_id, day_number);

CREATE TABLE IF NOT EXISTS leaderboard_snapshots (
  id           TEXT PRIMARY KEY,
  category     TEXT NOT NULL CHECK (category IN (
                 'overall','consistency','chapters','reading_time','observations','questions')),
  period       TEXT NOT NULL DEFAULT 'all_time',
  user_id      TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  display_name TEXT NOT NULL,
  value        INTEGER NOT NULL,                -- aggregate score/count ONLY, never note content
  rank         INTEGER NOT NULL,
  computed_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_leaderboard_cat ON leaderboard_snapshots(category, period, rank);

-- ─── Programme-run launch & finale (programme_launch_and_finale_v1) ───────
-- programme_config: key/value store for the ONE global run lifecycle —
-- start_at, join_window_closes_at (exclusive), programme_end_date (computed
-- once at window close), final_snapshot_at (set when the permanent snapshot
-- is taken). final_rankings: the one-time permanent final leaderboard
-- (run_id = run start date). final_rank_acks: one-time top-3 celebration
-- banner acknowledgement per user per run.
CREATE TABLE IF NOT EXISTS programme_config (
  key        TEXT PRIMARY KEY,
  value      TEXT NOT NULL,
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE IF NOT EXISTS final_rankings (
  run_id       TEXT NOT NULL,
  rank         INTEGER NOT NULL,
  user_id      TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  display_name TEXT NOT NULL,
  avatar_id    TEXT,
  total_points INTEGER NOT NULL,
  finished_at  TEXT,
  snapshot_at  TEXT NOT NULL,
  PRIMARY KEY (run_id, rank)
);
CREATE INDEX IF NOT EXISTS idx_final_rankings_user ON final_rankings(user_id);

CREATE TABLE IF NOT EXISTS final_rank_acks (
  user_id  TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  run_id   TEXT NOT NULL,
  acked_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  PRIMARY KEY (user_id, run_id)
);

-- ─── Seed: badge catalogue ──────────────────────────────────────────────────

INSERT OR IGNORE INTO badges (id, name, description, rule) VALUES
  ('streak-7',        '7-Day Streak',     'Read 7 reading days in a row',              'streak>=7'),
  ('streak-14',       '14-Day Streak',    'Read 14 reading days in a row',             'streak>=14'),
  ('streak-25',       '25-Day Streak',    'Read 25 reading days in a row',             'streak>=25'),
  ('finisher-50',     '50-Day Finisher',  'Complete all 50 reading days',              'days_completed>=50'),
  ('chapters-100',    '100 Chapters',     'Read 100 chapters of the New Testament',    'chapters>=100'),
  ('chapters-200',    '200 Chapters',     'Read 200 chapters of the New Testament',    'chapters>=200'),
  ('chapters-260',    '260 Chapters',     'Read the entire New Testament',             'chapters>=260'),
  ('audio-50',        '50 Audio Sessions','Complete 50 audio reading sessions',        'audio_sessions>=50'),
  ('observations-25', '25 Observations',  'Save 25 observation notes',                 'observations>=25'),
  ('questions-25',    '25 Questions',     'Save 25 question notes',                    'questions>=25');
-- Migration: admin_delete_and_login_v1
-- Adds dedicated admin credentials, admin sessions, login attempt tracking, and admin audit trail.

CREATE TABLE IF NOT EXISTS admin_credentials (
  id            TEXT PRIMARY KEY,
  username      TEXT NOT NULL UNIQUE COLLATE NOCASE,
  password_hash TEXT NOT NULL,
  salt          TEXT NOT NULL,
  iterations    INTEGER NOT NULL DEFAULT 100000,
  created_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE IF NOT EXISTS admin_sessions (
  id           TEXT PRIMARY KEY,
  admin_id     TEXT NOT NULL REFERENCES admin_credentials(id) ON DELETE CASCADE,
  expires_at   TEXT NOT NULL,
  created_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  last_seen_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  user_agent   TEXT
);
CREATE INDEX IF NOT EXISTS idx_admin_sessions_admin_id ON admin_sessions (admin_id);

CREATE TABLE IF NOT EXISTS admin_login_attempts (
  id           TEXT PRIMARY KEY,
  identifier   TEXT NOT NULL,
  attempted_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  success      INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_admin_login_attempts_lookup ON admin_login_attempts (identifier, attempted_at);

CREATE TABLE IF NOT EXISTS admin_audit (
  id                  TEXT PRIMARY KEY,
  admin_id            TEXT NOT NULL,
  action              TEXT NOT NULL,
  target_user_id      TEXT,
  target_display_name TEXT,
  day_number          INTEGER,
  points_reversed     INTEGER DEFAULT 0,
  previous_reading_seconds INTEGER DEFAULT 0,
  previous_quiz_score TEXT,
  request_id          TEXT,
  created_at          TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_admin_audit_request_id ON admin_audit (request_id);

-- Item 7a Profile pictures and upload tracking
CREATE TABLE IF NOT EXISTS profile_pictures (
  user_id      TEXT PRIMARY KEY REFERENCES profiles(id) ON DELETE CASCADE,
  content_type TEXT NOT NULL,
  bytes        BLOB NOT NULL,
  version      INTEGER NOT NULL DEFAULT 1,
  updated_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE INDEX IF NOT EXISTS idx_profile_pictures_user_id ON profile_pictures(user_id);

CREATE TABLE IF NOT EXISTS profile_picture_uploads (
  id          TEXT PRIMARY KEY,
  user_id     TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  uploaded_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE INDEX IF NOT EXISTS idx_profile_picture_uploads_user_date ON profile_picture_uploads(user_id, uploaded_at);
-- Migration: leader_inbox_and_community_v1
-- Adds leader inbox, version tracking, and community replies for observations and questions

CREATE TABLE IF NOT EXISTS leader_inbox (
  id TEXT PRIMARY KEY,
  note_id TEXT UNIQUE,
  author_user_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  type TEXT NOT NULL CHECK (type IN ('observation', 'question', 'prayer', 'application')),
  reference TEXT NOT NULL,
  text TEXT NOT NULL,
  show_name INTEGER NOT NULL DEFAULT 0,
  allow_group_share INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'new' CHECK (status IN ('new', 'answered', 'published', 'hidden')),
  first_sent_at TEXT,
  sent_at TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_leader_inbox_author ON leader_inbox(author_user_id);
CREATE INDEX IF NOT EXISTS idx_leader_inbox_status ON leader_inbox(status, created_at);

CREATE TABLE IF NOT EXISTS leader_inbox_versions (
  id TEXT PRIMARY KEY,
  inbox_id TEXT NOT NULL REFERENCES leader_inbox(id) ON DELETE CASCADE,
  text TEXT NOT NULL,
  edited_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_leader_inbox_versions_inbox ON leader_inbox_versions(inbox_id);

CREATE TABLE IF NOT EXISTS community_replies (
  id TEXT PRIMARY KEY,
  inbox_id TEXT NOT NULL REFERENCES leader_inbox(id) ON DELETE CASCADE,
  admin_id TEXT NOT NULL,
  text TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_community_replies_inbox ON community_replies(inbox_id);

-- Backfill existing observation and question notes into leader_inbox (with show_name = 0, status = 'new')
INSERT OR IGNORE INTO leader_inbox (id, note_id, author_user_id, type, reference, text, show_name, status, created_at, updated_at)
SELECT n.id, n.id, n.user_id, n.note_type,
       n.book || ' ' || n.chapter || CASE WHEN n.verse IS NOT NULL THEN ':' || n.verse ELSE '' END,
       n.body, 0, 'new', n.created_at, n.updated_at
FROM notes n
WHERE n.note_type IN ('observation', 'question');
-- Migration: announcements_v1
-- Adds programme announcements with admin composer and participant feed

CREATE TABLE IF NOT EXISTS announcements (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  created_by TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'archived')),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_announcements_status ON announcements(status, created_at);


-- Migration: community_chat_and_rollout_v1 (updated with v2 chat actor/read-marker schema)
CREATE TABLE IF NOT EXISTS community_chat_messages (
  id                  TEXT PRIMARY KEY,
  channel_type        TEXT NOT NULL CHECK (channel_type IN ('group', 'direct')),
  direct_thread_id    TEXT,
  sender_user_id      TEXT NOT NULL,
  sender_role         TEXT NOT NULL DEFAULT 'member' CHECK (sender_role IN ('member', 'admin')),
  sender_display_name TEXT NOT NULL DEFAULT '',
  recipient_user_id   TEXT,
  reply_to_message_id TEXT REFERENCES community_chat_messages(id) ON DELETE SET NULL,
  text                TEXT NOT NULL,
  is_deleted          INTEGER NOT NULL DEFAULT 0,
  deleted_by          TEXT,
  deleted_at          TEXT,
  client_msg_id       TEXT,
  created_at          TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at          TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE INDEX IF NOT EXISTS idx_chat_group_created
  ON community_chat_messages(channel_type, created_at);
CREATE INDEX IF NOT EXISTS idx_chat_group_updated
  ON community_chat_messages(channel_type, updated_at);
CREATE INDEX IF NOT EXISTS idx_chat_direct_thread_created
  ON community_chat_messages(channel_type, direct_thread_id, created_at);
CREATE INDEX IF NOT EXISTS idx_chat_direct_thread_updated
  ON community_chat_messages(channel_type, direct_thread_id, updated_at);
CREATE INDEX IF NOT EXISTS idx_chat_sender_created
  ON community_chat_messages(sender_user_id, created_at);
CREATE UNIQUE INDEX IF NOT EXISTS idx_chat_client_msg_id
  ON community_chat_messages(sender_user_id, client_msg_id) WHERE client_msg_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS community_chat_members (
  user_id             TEXT PRIMARY KEY,
  is_muted            INTEGER NOT NULL DEFAULT 0,
  muted_at            TEXT,
  muted_by            TEXT,
  last_read_group_at  TEXT,
  last_read_direct_at TEXT,
  updated_at          TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE IF NOT EXISTS community_chat_thread_reads (
  reader_id           TEXT NOT NULL,
  thread_id           TEXT NOT NULL,
  last_read_at        TEXT NOT NULL,
  updated_at          TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  PRIMARY KEY (reader_id, thread_id)
);

CREATE INDEX IF NOT EXISTS idx_chat_thread_reads_thread
  ON community_chat_thread_reads(thread_id);

CREATE TABLE IF NOT EXISTS app_releases (
  version_code        INTEGER PRIMARY KEY,
  version_name        TEXT NOT NULL,
  tag                 TEXT NOT NULL,
  apk_url             TEXT NOT NULL,
  size_bytes          INTEGER NOT NULL DEFAULT 0,
  sha256              TEXT,
  changelog           TEXT,
  rollout_state       TEXT NOT NULL DEFAULT 'hold' CHECK (rollout_state IN ('hold', 'admins_only', 'everyone')),
  mandatory           INTEGER NOT NULL DEFAULT 0,
  publish_to_forgebuild INTEGER NOT NULL DEFAULT 0,
  bridged             INTEGER NOT NULL DEFAULT 0,
  updated_by          TEXT,
  created_at          TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at          TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

INSERT OR IGNORE INTO programme_config (key, value, updated_at)
VALUES ('rest_day_catchup_cutoff_time', '19:00', strftime('%Y-%m-%dT%H:%M:%fZ','now'));

-- m2 (fix_round_nov29): anonymous app install-failure reports (no personal data).
CREATE TABLE IF NOT EXISTS install_reports (
  id                     TEXT PRIMARY KEY,
  reason                 TEXT NOT NULL,
  status_code            INTEGER,
  system_message         TEXT,
  device_model           TEXT,
  android_version        TEXT,
  abis                   TEXT,
  installed_version_code INTEGER,
  offered_version_code   INTEGER,
  created_at             TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_install_reports_reason ON install_reports (reason);


-- OTP incident Dec 5: every email send attempt is logged (no code values, no full addresses).
CREATE TABLE IF NOT EXISTS email_log (
  id              TEXT PRIMARY KEY,
  created_at      TEXT NOT NULL,
  kind            TEXT NOT NULL,          -- password_reset | verify_email | guard | other
  status          TEXT NOT NULL,          -- sent | failed | skipped_quota | no_account | warn_80
  provider_status INTEGER,
  message_id      TEXT,
  error_code      TEXT,
  addr_hash       TEXT,                   -- truncated SHA-256 of the lower-cased address
  addr_masked     TEXT
);
CREATE INDEX IF NOT EXISTS idx_email_log_created ON email_log (created_at);
CREATE INDEX IF NOT EXISTS idx_email_log_addr ON email_log (addr_hash, kind, created_at);

-- Leader-issued one-time sign-in codes: audit only (who, for whom, when). Never the code.
CREATE TABLE IF NOT EXISTS reset_code_audit (
  id             TEXT PRIMARY KEY,
  issued_by      TEXT NOT NULL,
  target_user_id TEXT NOT NULL,
  otp_id         TEXT,
  created_at     TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_reset_code_audit_by ON reset_code_audit (issued_by, created_at);
