// Apply SQL migrations in order (idempotent).
import fs from 'node:fs';
import path from 'node:path';
import { ROOT } from '../src/config.ts';
import { pool } from '../src/lib/db.ts';
const dir = path.join(ROOT, 'migrations');
await pool.exec("CREATE TABLE IF NOT EXISTS schema_migrations (name text PRIMARY KEY, applied_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')))");
for (const f of fs.readdirSync(dir).filter((f) => f.endsWith('.sql')).sort()) {
  const name = f.replace(/\.sql$/, '');
  const done = await pool.query('SELECT 1 FROM schema_migrations WHERE name=$1', [name]);
  if (done.rowCount) { console.log('skip', name); continue; }
  await pool.exec(fs.readFileSync(path.join(dir, f), 'utf8'));
  await pool.query('INSERT INTO schema_migrations(name) VALUES ($1) ON CONFLICT (name) DO NOTHING', [name]);   // record even if the file did not
  console.log('applied', name);
}
await pool.end();
