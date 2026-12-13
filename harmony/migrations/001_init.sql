-- HARMONY Digital Onboarding V2 — initial schema (PostgreSQL 14+)
-- All personal data is stored AES-256-GCM encrypted (columns *_enc).
BEGIN;
CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE TABLE IF NOT EXISTS schema_migrations (name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now());

CREATE TABLE users (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email         text NOT NULL UNIQUE,
  display_name  text NOT NULL,
  role          text NOT NULL CHECK (role IN ('viewer','editor','issuer')),
  can_issue     boolean NOT NULL DEFAULT false,      -- explicit authorisation for "issue for signature"
  password_hash text NOT NULL,
  totp_secret_enc bytea,
  mfa_enabled   boolean NOT NULL DEFAULT false,
  disabled      boolean NOT NULL DEFAULT false,
  created_at    timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE sessions (
  token_hash  text PRIMARY KEY,
  user_id     uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  mfa_ok      boolean NOT NULL DEFAULT false,
  csrf        text NOT NULL,
  ip          text,
  created_at  timestamptz NOT NULL DEFAULT now(),
  expires_at  timestamptz NOT NULL
);

CREATE TABLE applications (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),   -- random, never sequential, no PII
  status           text NOT NULL DEFAULT 'submitted' CHECK (status IN
                   ('submitted','review','approved','preparing','awaiting_signature','partial','signed_verified','archived',
                    'failed','declined','expired','revoked')),
  track            text NOT NULL CHECK (track IN ('A','B','C','D')),
  client_language  text NOT NULL CHECK (client_language IN ('he','en')),
  current_revision integer NOT NULL DEFAULT 1,
  version          integer NOT NULL DEFAULT 1,                     -- optimistic concurrency (If-Match)
  content_version  text NOT NULL,                                  -- form content / mapping version
  wa_opt_in        boolean NOT NULL DEFAULT false,
  wa_opt_in_at     timestamptz,
  email_verified_at timestamptz,
  phone_verified_at timestamptz,
  contact_hash     text,                                           -- hash of verified email+phone
  submit_idempotency_key text UNIQUE,
  manual_review    text,                                           -- set on race conditions (revoke vs complete)
  submitted_at     timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE revisions (
  id             bigserial PRIMARY KEY,
  application_id uuid NOT NULL REFERENCES applications(id),
  rev            integer NOT NULL,
  source         text NOT NULL CHECK (source IN ('client','admin','client_reconfirm')),
  data_enc       bytea NOT NULL,          -- full canonical answers
  data_hash      text NOT NULL,
  changed_keys   text[] NOT NULL DEFAULT '{}',
  change_enc     bytea,                   -- encrypted {key:{from,to}}, who/why
  reason         text,
  created_by     text NOT NULL,           -- 'client' or user id
  created_at     timestamptz NOT NULL DEFAULT now(),
  UNIQUE (application_id, rev)
);
-- the client's original submission (rev 1) is immutable
CREATE OR REPLACE FUNCTION forbid_revision_update() RETURNS trigger AS $$
BEGIN RAISE EXCEPTION 'revisions are append-only'; END; $$ LANGUAGE plpgsql;
CREATE TRIGGER revisions_append_only BEFORE UPDATE OR DELETE ON revisions FOR EACH ROW EXECUTE FUNCTION forbid_revision_update();

CREATE TABLE approvals (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  application_id  uuid NOT NULL REFERENCES applications(id),
  revision        integer NOT NULL,
  app_version     integer NOT NULL,
  idempotency_key text NOT NULL UNIQUE,
  preview_hash    text NOT NULL,
  data_hash       text NOT NULL,
  template_sha256 text NOT NULL,
  assets_hash     text NOT NULL,
  snapshot_enc    bytea NOT NULL,
  overlay         jsonb NOT NULL DEFAULT '{}',
  approved_by     uuid NOT NULL REFERENCES users(id),
  approved_at     timestamptz NOT NULL DEFAULT now(),
  approved_date_il text NOT NULL,          -- DD/MM/YYYY, Asia/Jerusalem
  status          text NOT NULL DEFAULT 'active' CHECK (status IN ('active','revoked','superseded','completed'))
);
CREATE UNIQUE INDEX approvals_one_active ON approvals(application_id) WHERE status = 'active';

CREATE TABLE envelopes (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  application_id    uuid NOT NULL REFERENCES applications(id),
  revision          integer NOT NULL,
  approval_id       uuid NOT NULL UNIQUE REFERENCES approvals(id),   -- one envelope per approved version
  provider          text NOT NULL,
  provider_envelope_id text,
  status            text NOT NULL DEFAULT 'creating' CHECK (status IN
                    ('creating','unknown','sent','partial','completed','verified','declined','expired','revoked','failed')),
  signing_link_enc  bytea,
  anchors           jsonb NOT NULL DEFAULT '[]',
  required_actions  integer NOT NULL DEFAULT 14,
  callback_secret_hash text,
  issued_sha256     text,
  signed_sha256     text,
  last_checked_at   timestamptz,
  created_at        timestamptz NOT NULL DEFAULT now(),
  completed_at      timestamptz,
  revoked_at        timestamptz
);

CREATE TABLE page_actions (
  id          bigserial PRIMARY KEY,
  envelope_id uuid NOT NULL REFERENCES envelopes(id),
  page        integer NOT NULL CHECK (page BETWEEN 1 AND 14),
  action      text NOT NULL,
  at          timestamptz NOT NULL,
  source      text NOT NULL,
  UNIQUE (envelope_id, page, action)
);

CREATE TABLE webhook_events (
  id            bigserial PRIMARY KEY,
  provider      text NOT NULL,
  event_id      text NOT NULL UNIQUE,      -- dedupe
  envelope_id   uuid REFERENCES envelopes(id),
  event_type    text,
  signature_ok  boolean NOT NULL,
  raw_enc       bytea NOT NULL,
  received_at   timestamptz NOT NULL DEFAULT now(),
  status        text NOT NULL DEFAULT 'stored' CHECK (status IN ('stored','processed','rejected','ignored')),
  note          text
);

CREATE TABLE documents (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  application_id uuid NOT NULL REFERENCES applications(id),
  revision       integer,
  kind           text NOT NULL CHECK (kind IN ('passport','preview','issued','signed','evidence')),
  storage_path   text NOT NULL,           -- relative to PRIVATE_DIR, never under the web root
  sha256         text NOT NULL,
  size_bytes     integer NOT NULL,
  mime           text NOT NULL,
  immutable      boolean NOT NULL DEFAULT true,
  created_at     timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE outbox (
  id             bigserial PRIMARY KEY,
  application_id uuid NOT NULL REFERENCES applications(id),
  revision       integer NOT NULL,
  job            text NOT NULL CHECK (job IN ('review_mail','render_and_issue','invite_email','invite_whatsapp',
                                              'verify_and_archive','signed_admin_mail','client_thanks','reconcile')),
  channel        text NOT NULL,
  recipient_id   text NOT NULL,
  dedupe_key     text NOT NULL UNIQUE,     -- application+revision+job+channel+recipient_id
  status         text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','running','done','failed','dead','blocked','cancelled','unknown')),
  run_at         timestamptz NOT NULL DEFAULT now(),
  attempts       integer NOT NULL DEFAULT 0,
  max_attempts   integer NOT NULL DEFAULT 6,
  lease_owner    text,
  lease_until    timestamptz,
  provider_ref   text,
  last_error     text,
  payload        jsonb NOT NULL DEFAULT '{}',
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  done_at        timestamptz
);
CREATE INDEX outbox_due ON outbox(status, run_at);

CREATE TABLE audit_events (
  id             bigserial PRIMARY KEY,
  application_id uuid,
  actor          text NOT NULL,
  action         text NOT NULL,
  details_enc    bytea,
  ip             text,
  at             timestamptz NOT NULL DEFAULT now()
);
CREATE OR REPLACE FUNCTION forbid_audit_change() RETURNS trigger AS $$
BEGIN RAISE EXCEPTION 'audit is append-only'; END; $$ LANGUAGE plpgsql;
CREATE TRIGGER audit_append_only BEFORE UPDATE OR DELETE ON audit_events FOR EACH ROW EXECUTE FUNCTION forbid_audit_change();

CREATE TABLE secure_links (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  token_hash     text NOT NULL UNIQUE,
  application_id uuid NOT NULL REFERENCES applications(id),
  envelope_id    uuid REFERENCES envelopes(id),
  purpose        text NOT NULL CHECK (purpose IN ('sign','signed_copy','verify_contact')),
  expires_at     timestamptz NOT NULL,
  revoked_at     timestamptz,
  otp_hash       text,
  otp_expires_at timestamptz,
  otp_attempts   integer NOT NULL DEFAULT 0,
  verified_at    timestamptz,
  meta           jsonb NOT NULL DEFAULT '{}',
  created_at     timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE phone_checks (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  phone_hash  text NOT NULL,
  code_hash   text NOT NULL,
  attempts    integer NOT NULL DEFAULT 0,
  expires_at  timestamptz NOT NULL,
  verified_at timestamptz,
  proof_hash  text,
  created_at  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE settings (key text PRIMARY KEY, value jsonb NOT NULL, updated_at timestamptz NOT NULL DEFAULT now());

INSERT INTO schema_migrations(name) VALUES ('001_init');
COMMIT;
