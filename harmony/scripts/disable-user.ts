// Disable an admin user and end their sessions (kept for the audit trail; never deleted).
// Usage: node scripts/disable-user.ts <email>
import { pool } from '../src/lib/db.ts';
const email = (process.argv[2] || '').toLowerCase();
if (!email) { console.error('usage: node scripts/disable-user.ts <email>'); process.exit(2); }
const r = await pool.query('UPDATE users SET disabled=1 WHERE email=$1 RETURNING id', [email]);
if (!r.rowCount) { console.log(`no user ${email}`); await pool.end(); process.exit(0); }
await pool.query('DELETE FROM sessions WHERE user_id=$1', [r.rows[0].id]);
console.log(`user ${email} disabled, sessions ended`);
await pool.end();
