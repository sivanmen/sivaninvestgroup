-- Permanent deletion of an application (owner action in the admin). Revisions and the audit log stay append-only,
-- except for rows of an application listed in purge_allow while its purge transaction runs.
BEGIN;
CREATE TABLE IF NOT EXISTS purge_allow (application_id TEXT PRIMARY KEY);
DROP TRIGGER IF EXISTS revisions_no_delete;
CREATE TRIGGER revisions_no_delete BEFORE DELETE ON revisions
  WHEN NOT EXISTS (SELECT 1 FROM purge_allow WHERE application_id = OLD.application_id)
  BEGIN SELECT RAISE(ABORT, 'revisions are append-only'); END;
DROP TRIGGER IF EXISTS audit_no_delete;
CREATE TRIGGER audit_no_delete BEFORE DELETE ON audit_events
  WHEN NOT EXISTS (SELECT 1 FROM purge_allow WHERE application_id = OLD.application_id)
  BEGIN SELECT RAISE(ABORT, 'audit is append-only'); END;
INSERT INTO schema_migrations(name) VALUES ('004_purge') ON CONFLICT (name) DO NOTHING;
COMMIT;
