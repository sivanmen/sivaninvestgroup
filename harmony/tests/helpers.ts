// Test harness: isolated DB (harmony_test) + isolated PRIVATE_DIR + in-process server on :8799.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';

export const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const PRIV = fs.mkdtempSync(path.join(os.tmpdir(), 'harmony-test-'));
const PORT = 8799;
Object.assign(process.env, {
  NODE_ENV: 'test', DATABASE_URL: process.env.TEST_DATABASE_URL || 'postgres://harmony:harmony_local_dev@127.0.0.1:5432/harmony_test',
  PRIVATE_DIR: PRIV, DATA_KEY: crypto.randomBytes(32).toString('base64'), APP_SECRET: crypto.randomBytes(32).toString('hex'),
  DISPATCH_TOKEN: 'test-dispatch-token-0123456789', PUBLIC_BASE_URL: `http://127.0.0.1:${PORT}`, ALLOW_MOCK_PROVIDER: '1', HARMONY_TEST_CLOCK: '1', LOG_LEVEL: 'warn', HARMONY_RATE_LIMIT: 'off',
});
const conf = JSON.parse(fs.readFileSync(path.join(ROOT, 'config', 'Config.example.json'), 'utf8'));
Object.assign(conf, { dispatch_enabled: true, scheduler: 'n8n', allow_demo_assets_in_staging: true });
conf.officer.role_approved = true;
conf.jobs.backoff_seconds = [0, 0, 0, 0, 0, 0];
conf.reconcile_minutes = 0;
fs.writeFileSync(path.join(PRIV, 'Config.json'), JSON.stringify(conf));
execFileSync('python3', ['-I', path.join(ROOT, 'tools', 'make_demo_assets.py'), path.join(PRIV, 'assets')]);

// fresh schema
execFileSync('psql', [process.env.DATABASE_URL!, '-q', '-c', 'DROP SCHEMA public CASCADE; CREATE SCHEMA public;'], { stdio: 'ignore' });
execFileSync('psql', [process.env.DATABASE_URL!, '-q', '-v', 'ON_ERROR_STOP=1', '-f', path.join(ROOT, 'migrations', '001_init.sql')], { stdio: 'ignore' });

export const BASE = `http://127.0.0.1:${PORT}`;
export const PRIVATE_DIR = PRIV;
export const mod = {
  server: await import('../src/server.ts'),
  db: await import('../src/lib/db.ts'),
  crypto: await import('../src/lib/crypto.ts'),
  worker: await import('../src/jobs/worker.ts'),
  mockp: await import('../src/adapters/mockProvider.ts'),
  mail: await import('../src/adapters/mail.ts'),
  wa: await import('../src/adapters/whatsapp.ts'),
  storage: await import('../src/lib/storage.ts'),
};
export const app = await mod.server.build();
await app.listen({ port: PORT, host: '127.0.0.1' });

export async function createUser(email: string, role: string, canIssue = false) {
  const secret = mod.crypto.newTotpSecret();
  await mod.db.q(`INSERT INTO users(email, display_name, role, can_issue, password_hash, totp_secret_enc, mfa_enabled) VALUES ($1,$2,$3,$4,$5,$6,true)`,
    [email, email, role, canIssue, mod.crypto.hashPassword('Test-Password-123'), mod.crypto.encrypt({ secret })]);
  return secret;
}

export class Admin {
  cookie = ''; csrf = '';
  async login(email: string, secret: string | null) {
    let r = await fetch(BASE + '/harmony-api/admin/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, password: 'Test-Password-123' }) });
    this.cookie = (r.headers.get('set-cookie') || '').split(';')[0];
    this.csrf = (await r.json()).csrf;
    if (secret) { r = await this.req('POST', '/harmony-api/admin/mfa', { code: mod.crypto.totp(secret) }); if (r.status !== 200) throw new Error('mfa failed'); }
    return this;
  }
  req(method: string, p: string, body?: any, headers: Record<string, string> = {}) {
    return fetch(BASE + p, { method, headers: { cookie: this.cookie, 'x-csrf': this.csrf, ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
  }
}

export async function verifyContact(channel: 'email' | 'phone', target: string) {
  const s = await (await fetch(BASE + '/harmony-api/contact/start', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ channel, target }) })).json();
  const c = await (await fetch(BASE + '/harmony-api/contact/confirm', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id: s.id, code: s.demo_code }) })).json();
  return c.proof as string;
}

export function sample(track: 'A' | 'B' | 'C' | 'D', lang: 'he' | 'en', over: any = {}) {
  const he = lang === 'he';
  return {
    client_language: lang, project: 'harmony-chania', track, amount: '100000',
    first_name: he ? 'דנה' : 'Dana', last_name: he ? 'לוי' : 'Levi', full_name: he ? 'דנה לוי-כהן (Dana)' : 'Dana Levi-Cohen',
    id_number: '012345674', birth_date: '1980-03-15', gender: 'female', marital_status: 'married', birth_place: he ? 'חיפה, ישראל' : 'Haifa, Israel',
    citizenships: ['IL', 'GR'], occupation: he ? 'מהנדסת תוכנה' : 'Software engineer', email: `dana.${track.toLowerCase()}.${lang}@example.com`, mobile: '+972501234567', wa_opt_in: true,
    street: he ? 'רחוב הרצל 12א' : '12A Herzl St', entrance: 'B', floor: '03', flat: '7', city: he ? 'תל אביב' : 'Tel Aviv', postal_code: '0612345', country: 'IL',
    passport_first: 'DANA', passport_last: 'LEVI COHEN', passport_number: '0123456789', passport_country: 'IL', passport_issue: '2020-01-10', passport_expiry: '2030-01-09',
    account_holder: he ? 'דנה לוי' : 'Dana Levi', bank_name: he ? 'בנק לאומי' : 'Bank Leumi', bank_country: 'IL', bank_code: '010', branch: '0800', account_number: '0012345678',
    iban: 'IL620108000000099999999', bic: 'LUMIILITXXX',
    us_citizen: 'no', us_tax: 'no', green_card: 'no', us_person: 'no', tax_1_country: 'IL', tax_1_tin: '012345674',
    wealth: 'salary', purpose: 'income', transfer_source: 'own_il', pep: 'no', nominate: 'yes', beneficiary_count: '2',
    beneficiary_1_name: he ? 'יואב לוי' : 'Yoav Levi', beneficiary_1_id: '000000018', beneficiary_1_dob: '2008-06-01', beneficiary_1_relation: 'child', beneficiary_1_sex: 'male', beneficiary_1_share: '50',
    beneficiary_2_name: he ? 'נועה לוי' : 'Noa Levi', beneficiary_2_id: '000000026', beneficiary_2_dob: '2011-09-21', beneficiary_2_relation: 'child', beneficiary_2_sex: 'female', beneficiary_2_share: '50',
    decl_accuracy: true, decl_understanding: true, decl_privacy: true, decl_esign: true,
    ...over,
  };
}

export const PASSPORT_JPEG = Buffer.from('/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxA=', 'base64');

export async function submit(data: any, opts: { idem?: string; proofs?: boolean; file?: Buffer | null } = {}) {
  const payload: any = { ...data };
  if (opts.proofs !== false) { payload.email_proof = await verifyContact('email', data.email); payload.phone_proof = await verifyContact('phone', data.mobile); }
  const fd = new FormData();
  fd.append('payload', JSON.stringify(payload));
  if (opts.file !== null) fd.append('passport', new Blob([new Uint8Array(opts.file || PASSPORT_JPEG)], { type: 'image/jpeg' }), 'passport.jpg');
  const r = await fetch(BASE + '/harmony-api/applications', { method: 'POST', body: fd, headers: { 'idempotency-key': opts.idem || crypto.randomUUID() } });
  return { status: r.status, body: await r.json() };
}

export async function latestAppId() { return (await mod.db.one('SELECT id FROM applications ORDER BY submitted_at DESC LIMIT 1')).id as string; }
export async function drain(rounds = 6) { let total = { ok: 0, failed: 0 }; for (let i = 0; i < rounds; i++) { const r: any = await mod.worker.dispatchOnce(50); total.ok += r.ok; total.failed += r.failed; if (!r.claimed) break; } return total; }
export function mockOutbox() {
  const d = path.join(PRIV, 'outbox-mock');
  if (!fs.existsSync(d)) return [];
  const KIND: Record<string, string> = { review_mail: 'review', invite_email: 'invite', client_thanks: 'thanks', signed_admin_mail: 'signed_admin', contact_code: 'code' };
  return fs.readdirSync(d).filter((f) => f.endsWith('.json')).sort().map((f) => {
    const m = JSON.parse(fs.readFileSync(path.join(d, f), 'utf8'));
    m.kind = KIND[m.tag] || m.tag || (String(m.id).startsWith('mock-wa') ? 'whatsapp' : 'other');
    const h = path.join(d, m.id + '.html');
    m.html = fs.existsSync(h) ? fs.readFileSync(h, 'utf8') : '';
    m.to = Array.isArray(m.to) ? m.to : [m.to].filter(Boolean);
    m.attachments = m.attachments || [];
    for (const a of m.attachments) if (!a.cid) a.sha256 = crypto.createHash('sha256').update(fs.readFileSync(path.join(d, `${m.id}.att-${a.filename}`))).digest('hex');
    m.attachments = m.attachments.filter((a: any) => !a.cid);
    return m;
  });
}
export const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
export const outboxMark = () => new Set(mockOutbox().map((m: any) => m.id));
export const outboxSince = (mark: Set<string>) => mockOutbox().filter((m: any) => !mark.has(m.id));
