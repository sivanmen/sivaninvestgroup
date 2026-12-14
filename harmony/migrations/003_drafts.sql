-- Drafts: what a client entered so far, saved on every step (before the final submit).
-- The answers are encrypted like revisions; only the step counters are in clear text.
BEGIN;
CREATE TABLE IF NOT EXISTS drafts (
  id             TEXT PRIMARY KEY DEFAULT (lower(hex(randomblob(4)))||'-'||lower(hex(randomblob(2)))||'-4'||substr(lower(hex(randomblob(2))),2)||'-'||substr('89ab',1+(abs(random())%4),1)||substr(lower(hex(randomblob(2))),2)||'-'||lower(hex(randomblob(6)))),
  token_hash     text NOT NULL UNIQUE,        -- the browser holds the token; we keep only its hash
  status         text NOT NULL DEFAULT 'open' CHECK (status IN ('open','submitted','discarded')),
  data_enc       BLOB NOT NULL,
  lang           text NOT NULL DEFAULT 'he',
  last_step      integer NOT NULL DEFAULT 0,  -- 1-based number of the last step the client completed
  last_step_id   text,
  steps_total    integer NOT NULL DEFAULT 13,
  application_id TEXT REFERENCES applications(id),
  captcha_score  REAL,
  created_at     TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at     TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS drafts_open ON drafts(status, updated_at);
INSERT INTO schema_migrations(name) VALUES ('003_drafts') ON CONFLICT (name) DO NOTHING;
COMMIT;
