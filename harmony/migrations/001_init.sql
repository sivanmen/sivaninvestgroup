-- HARMONY Digital Onboarding V2 — initial schema (SQLite 3.35+, via node:sqlite). Timestamps: ISO-8601 UTC text.
-- All personal data is stored AES-256-GCM encrypted (columns *_enc).
BEGIN;

CREATE TABLE IF NOT EXISTS schema_migrations (name text PRIMARY KEY, applied_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')));

CREATE TABLE users (
  id            TEXT PRIMARY KEY DEFAULT (lower(hex(randomblob(4)))||'-'||lower(hex(randomblob(2)))||'-4'||substr(lower(hex(randomblob(2))),2)||'-'||substr('89ab',1+(abs(random())%4),1)||substr(lower(hex(randomblob(2))),2)||'-'||lower(hex(randomblob(6)))),
  email         text NOT NULL UNIQUE,
  display_name  text NOT NULL,
  role          text NOT NULL CHECK (role IN ('viewer','editor','issuer')),
  can_issue     INTEGER NOT NULL DEFAULT 0,      -- explicit authorisation for "issue for signature"
  password_hash text NOT NULL,
  totp_secret_enc BLOB,
  mfa_enabled   INTEGER NOT NULL DEFAULT 0,
  disabled      INTEGER NOT NULL DEFAULT 0,
  created_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE sessions (
  token_hash  text PRIMARY KEY,
  user_id     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  mfa_ok      INTEGER NOT NULL DEFAULT 0,
  csrf        text NOT NULL,
  ip          text,
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  expires_at  TEXT NOT NULL
);

CREATE TABLE applications (
  id               TEXT PRIMARY KEY DEFAULT (lower(hex(randomblob(4)))||'-'||lower(hex(randomblob(2)))||'-4'||substr(lower(hex(randomblob(2))),2)||'-'||substr('89ab',1+(abs(random())%4),1)||substr(lower(hex(randomblob(2))),2)||'-'||lower(hex(randomblob(6)))),   -- random, never sequential, no PII
  status           text NOT NULL DEFAULT 'submitted' CHECK (status IN
                   ('submitted','review','approved','preparing','awaiting_signature','partial','signed_verified','archived',
                    'failed','declined','expired','revoked')),
  track            text NOT NULL CHECK (track IN ('A','B','C','D')),
  client_language  text NOT NULL CHECK (client_language IN ('he','en')),
  current_revision integer NOT NULL DEFAULT 1,
  version          integer NOT NULL DEFAULT 1,                     -- optimistic concurrency (If-Match)
  content_version  text NOT NULL,                                  -- form content / mapping version
  wa_opt_in        INTEGER NOT NULL DEFAULT 0,
  wa_opt_in_at     TEXT,
  email_verified_at TEXT,
  phone_verified_at TEXT,
  contact_hash     text,                                           -- hash of verified email+phone
  submit_idempotency_key text UNIQUE,
  manual_review    text,                                           -- set on race conditions (revoke vs complete)
  submitted_at     TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at       TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE revisions (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  application_id TEXT NOT NULL REFERENCES applications(id),
  rev            integer NOT NULL,
  source         text NOT NULL CHECK (source IN ('client','admin','client_reconfirm')),
  data_enc       BLOB NOT NULL,          -- full canonical answers
  data_hash      text NOT NULL,
  changed_keys   TEXT NOT NULL DEFAULT '[]',
  change_enc     BLOB,                   -- encrypted {key:{from,to}}, who/why
  reason         text,
  created_by     text NOT NULL,           -- 'client' or user id
  created_at     TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE (application_id, rev)
);
-- the client's original submission (rev 1) is immutable
CREATE TRIGGER revisions_no_update BEFORE UPDATE ON revisions BEGIN SELECT RAISE(ABORT, 'revisions are append-only'); END;
CREATE TRIGGER revisions_no_delete BEFORE DELETE ON revisions BEGIN SELECT RAISE(ABORT, 'revisions are append-only'); END;

CREATE TABLE approvals (
  id              TEXT PRIMARY KEY DEFAULT (lower(hex(randomblob(4)))||'-'||lower(hex(randomblob(2)))||'-4'||substr(lower(hex(randomblob(2))),2)||'-'||substr('89ab',1+(abs(random())%4),1)||substr(lower(hex(randomblob(2))),2)||'-'||lower(hex(randomblob(6)))),
  application_id  TEXT NOT NULL REFERENCES applications(id),
  revision        integer NOT NULL,
  app_version     integer NOT NULL,
  idempotency_key text NOT NULL UNIQUE,
  preview_hash    text NOT NULL,
  data_hash       text NOT NULL,
  template_sha256 text NOT NULL,
  assets_hash     text NOT NULL,
  snapshot_enc    BLOB NOT NULL,
  overlay         TEXT NOT NULL DEFAULT '{}',
  approved_by     TEXT NOT NULL REFERENCES users(id),
  approved_at     TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  approved_date_il text NOT NULL,          -- DD/MM/YYYY, Asia/Jerusalem
  status          text NOT NULL DEFAULT 'active' CHECK (status IN ('active','revoked','superseded','completed'))
);
CREATE UNIQUE INDEX approvals_one_active ON approvals(application_id) WHERE status = 'active';

CREATE TABLE envelopes (
  id                TEXT PRIMARY KEY DEFAULT (lower(hex(randomblob(4)))||'-'||lower(hex(randomblob(2)))||'-4'||substr(lower(hex(randomblob(2))),2)||'-'||substr('89ab',1+(abs(random())%4),1)||substr(lower(hex(randomblob(2))),2)||'-'||lower(hex(randomblob(6)))),
  application_id    TEXT NOT NULL REFERENCES applications(id),
  revision          integer NOT NULL,
  approval_id       TEXT NOT NULL UNIQUE REFERENCES approvals(id),   -- one envelope per approved version
  provider          text NOT NULL,
  provider_envelope_id text,
  status            text NOT NULL DEFAULT 'creating' CHECK (status IN
                    ('creating','unknown','sent','partial','completed','verified','declined','expired','revoked','failed')),
  signing_link_enc  BLOB,
  anchors           TEXT NOT NULL DEFAULT '[]',
  required_actions  integer NOT NULL DEFAULT 14,
  callback_secret_hash text,
  issued_sha256     text,
  signed_sha256     text,
  last_checked_at   TEXT,
  created_at        TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  completed_at      TEXT,
  revoked_at        TEXT
);

CREATE TABLE page_actions (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  envelope_id TEXT NOT NULL REFERENCES envelopes(id),
  page        integer NOT NULL CHECK (page BETWEEN 1 AND 14),
  action      text NOT NULL,
  at          TEXT NOT NULL,
  source      text NOT NULL,
  UNIQUE (envelope_id, page, action)
);

CREATE TABLE webhook_events (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  provider      text NOT NULL,
  event_id      text NOT NULL UNIQUE,      -- dedupe
  envelope_id   TEXT REFERENCES envelopes(id),
  event_type    text,
  signature_ok  INTEGER NOT NULL,
  raw_enc       BLOB NOT NULL,
  received_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  status        text NOT NULL DEFAULT 'stored' CHECK (status IN ('stored','processed','rejected','ignored')),
  note          text
);

CREATE TABLE documents (
  id             TEXT PRIMARY KEY DEFAULT (lower(hex(randomblob(4)))||'-'||lower(hex(randomblob(2)))||'-4'||substr(lower(hex(randomblob(2))),2)||'-'||substr('89ab',1+(abs(random())%4),1)||substr(lower(hex(randomblob(2))),2)||'-'||lower(hex(randomblob(6)))),
  application_id TEXT NOT NULL REFERENCES applications(id),
  revision       integer,
  kind           text NOT NULL CHECK (kind IN ('passport','preview','issued','signed','evidence')),
  storage_path   text NOT NULL,           -- relative to PRIVATE_DIR, never under the web root
  sha256         text NOT NULL,
  size_bytes     integer NOT NULL,
  mime           text NOT NULL,
  immutable      INTEGER NOT NULL DEFAULT 1,
  created_at     TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE outbox (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  application_id TEXT NOT NULL REFERENCES applications(id),
  revision       integer NOT NULL,
  job            text NOT NULL CHECK (job IN ('review_mail','render_and_issue','invite_email','invite_whatsapp',
                                              'verify_and_archive','signed_admin_mail','client_thanks','reconcile','client_receipt')),
  channel        text NOT NULL,
  recipient_id   text NOT NULL,
  dedupe_key     text NOT NULL UNIQUE,     -- application+revision+job+channel+recipient_id
  status         text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','running','done','failed','dead','blocked','cancelled','unknown')),
  run_at         TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  attempts       integer NOT NULL DEFAULT 0,
  max_attempts   integer NOT NULL DEFAULT 6,
  lease_owner    text,
  lease_until    TEXT,
  provider_ref   text,
  last_error     text,
  payload        TEXT NOT NULL DEFAULT '{}',
  created_at     TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at     TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  done_at        TEXT
);
CREATE INDEX outbox_due ON outbox(status, run_at);

CREATE TABLE audit_events (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  application_id uuid,
  actor          text NOT NULL,
  action         text NOT NULL,
  details_enc    BLOB,
  ip             text,
  at             TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE TRIGGER audit_no_update BEFORE UPDATE ON audit_events BEGIN SELECT RAISE(ABORT, 'audit is append-only'); END;
CREATE TRIGGER audit_no_delete BEFORE DELETE ON audit_events BEGIN SELECT RAISE(ABORT, 'audit is append-only'); END;

CREATE TABLE secure_links (
  id             TEXT PRIMARY KEY DEFAULT (lower(hex(randomblob(4)))||'-'||lower(hex(randomblob(2)))||'-4'||substr(lower(hex(randomblob(2))),2)||'-'||substr('89ab',1+(abs(random())%4),1)||substr(lower(hex(randomblob(2))),2)||'-'||lower(hex(randomblob(6)))),
  token_hash     text NOT NULL UNIQUE,
  application_id TEXT NOT NULL REFERENCES applications(id),
  envelope_id    TEXT REFERENCES envelopes(id),
  purpose        text NOT NULL CHECK (purpose IN ('sign','signed_copy','verify_contact')),
  expires_at     TEXT NOT NULL,
  revoked_at     TEXT,
  otp_hash       text,
  otp_expires_at TEXT,
  otp_attempts   integer NOT NULL DEFAULT 0,
  verified_at    TEXT,
  meta           TEXT NOT NULL DEFAULT '{}',
  created_at     TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE phone_checks (
  id          TEXT PRIMARY KEY DEFAULT (lower(hex(randomblob(4)))||'-'||lower(hex(randomblob(2)))||'-4'||substr(lower(hex(randomblob(2))),2)||'-'||substr('89ab',1+(abs(random())%4),1)||substr(lower(hex(randomblob(2))),2)||'-'||lower(hex(randomblob(6)))),
  phone_hash  text NOT NULL,
  code_hash   text NOT NULL,
  attempts    integer NOT NULL DEFAULT 0,
  expires_at  TEXT NOT NULL,
  verified_at TEXT,
  proof_hash  text,
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE settings (key text PRIMARY KEY, value TEXT NOT NULL, updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')));

-- single-scheduler lease (replaces the PostgreSQL advisory lock)
CREATE TABLE locks (name text PRIMARY KEY, owner text NOT NULL, until TEXT NOT NULL);

INSERT INTO schema_migrations(name) VALUES ('001_init');
COMMIT;
