// Create an admin user with TOTP MFA. Prints the TOTP secret ONCE (add it to an authenticator app).
// Usage: node scripts/create-user.ts <email> <display name> <viewer|editor|issuer> [--can-issue]
// Password is read from env NEW_USER_PASSWORD (never from argv/history).
import { pool } from '../src/lib/db.ts';
import { encrypt, hashPassword, newTotpSecret } from '../src/lib/crypto.ts';
const [email, name, role] = process.argv.slice(2);
const canIssue = process.argv.includes('--can-issue');
const pw = process.env.NEW_USER_PASSWORD || '';
if (!email || !name || !['viewer', 'editor', 'issuer'].includes(role) || pw.length < 12) {
  console.error('usage: NEW_USER_PASSWORD=... node scripts/create-user.ts <email> <name> <viewer|editor|issuer> [--can-issue]  (password >= 12 chars)'); process.exit(2);
}
if (canIssue && role !== 'issuer') { console.error('--can-issue requires role issuer'); process.exit(2); }
const secret = newTotpSecret();
await pool.query(`INSERT INTO users(email, display_name, role, can_issue, password_hash, totp_secret_enc, mfa_enabled) VALUES ($1,$2,$3,$4,$5,$6,true)
  ON CONFLICT (email) DO UPDATE SET display_name=EXCLUDED.display_name, role=EXCLUDED.role, can_issue=EXCLUDED.can_issue, password_hash=EXCLUDED.password_hash, totp_secret_enc=EXCLUDED.totp_secret_enc, mfa_enabled=true`,
  [email.toLowerCase(), name, role, canIssue, hashPassword(pw), encrypt({ secret })]);
console.log(`user ${email} (${role}${canIssue ? ', can issue' : ''}) ready`);
console.log(`TOTP secret (shown once): ${secret}`);
console.log(`otpauth://totp/HARMONY:${encodeURIComponent(email)}?secret=${secret}&issuer=HARMONY`);
await pool.end();
