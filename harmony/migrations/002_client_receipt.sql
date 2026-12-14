-- Rebuild outbox so its job CHECK accepts 'client_receipt' (SQLite cannot ALTER a CHECK).
BEGIN;
CREATE TABLE outbox_new (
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
INSERT INTO outbox_new SELECT id, application_id, revision, job, channel, recipient_id, dedupe_key, status, run_at, attempts, max_attempts, lease_owner, lease_until, provider_ref, last_error, payload, created_at, updated_at, done_at FROM outbox;
DROP TABLE outbox;
ALTER TABLE outbox_new RENAME TO outbox;
CREATE INDEX IF NOT EXISTS outbox_due ON outbox(status, run_at);
INSERT INTO schema_migrations(name) VALUES ('002_client_receipt') ON CONFLICT (name) DO NOTHING;
COMMIT;
