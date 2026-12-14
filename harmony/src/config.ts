// Runtime configuration: secrets from env (server only), settings from Config.json.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function loadEnvFile(file: string) {
  if (!fs.existsSync(file)) return;
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/.exec(line);
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^"(.*)"$/, '$1');
  }
}
if (process.env.HARMONY_ENV_FILE) loadEnvFile(process.env.HARMONY_ENV_FILE);

const env = process.env;
export const PRIVATE_DIR = path.resolve(env.PRIVATE_DIR || path.join(ROOT, '..', '..', 'harmony-private'));

function readConfig() {
  const custom = path.join(PRIVATE_DIR, 'Config.json');
  const file = fs.existsSync(custom) ? custom : path.join(ROOT, 'config', 'Config.example.json');
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

export const settings: any = readConfig();
/** Two-step login (TOTP). Default on; the owner may turn it off in Config.json: "admin": { "mfa_required": false }. */
export const mfaRequired = (): boolean => settings.admin?.mfa_required !== false;

function req(name: string, fallback?: string) {
  const v = env[name] ?? fallback;
  if (v === undefined || v === '') throw new Error(`Missing env ${name}`);
  return v;
}

export const cfg = {
  port: +(env.PORT || 8787),
  host: env.HOST || '127.0.0.1',
  databaseUrl: env.DATABASE_URL || 'sqlite:' + path.join(PRIVATE_DIR, 'db', 'harmony.db'),
  dataKey: Buffer.from(req('DATA_KEY'), 'base64'),
  appSecret: req('APP_SECRET'),
  dispatchToken: env.DISPATCH_TOKEN || '',
  python: env.PYTHON_BIN || 'python3',
  publicBase: (env.PUBLIC_BASE_URL || settings.public_base_url).replace(/\/$/, ''),
  allowMock: env.ALLOW_MOCK_PROVIDER === '1',
  // HARMONY_ENV wins over NODE_ENV: a host (e.g. Passenger) may force NODE_ENV=production on a staging install.
  production: (env.HARMONY_ENV || env.NODE_ENV) === 'production',
  resendKey: env.RESEND_API_KEY || '',
  recaptchaSecret: env.RECAPTCHA_SECRET || '',
  wa: { phoneNumberId: env.WA_PHONE_NUMBER_ID || '', token: env.WA_ACCESS_TOKEN || '' },
  powerdoc: {
    apiKey: env.POWERDOC_API_KEY || '',
    accountToken: env.POWERDOC_ACCOUNT_TOKEN || '',
    callbackToken: env.POWERDOC_CALLBACK_TOKEN || '',
  },
  testClock: env.HARMONY_TEST_CLOCK === '1',
};
if (cfg.dataKey.length !== 32) throw new Error('DATA_KEY must be 32 bytes (base64)');

// ---- connections entered by the owner in the admin "Connections" screen ---------------------------
// Stored encrypted (AES-256-GCM, DATA_KEY) in PRIVATE_DIR/connections.enc; they override empty env values.
export const CONNECTIONS_FILE = path.join(PRIVATE_DIR, 'connections.enc');
export function readConnections(): { secrets: Record<string, string>; settings: Record<string, any> } {
  try {
    const buf = fs.readFileSync(CONNECTIONS_FILE);
    const d = crypto.createDecipheriv('aes-256-gcm', cfg.dataKey, buf.subarray(0, 12));
    d.setAuthTag(buf.subarray(12, 28));
    const j = JSON.parse(Buffer.concat([d.update(buf.subarray(28)), d.final()]).toString('utf8'));
    return { secrets: j.secrets || {}, settings: j.settings || {} };
  } catch { return { secrets: {}, settings: {} }; }
}
export function applyConnections() {
  const { secrets: s, settings: o } = readConnections();
  if (s.RESEND_API_KEY) cfg.resendKey = s.RESEND_API_KEY;
  if (s.RECAPTCHA_SECRET) cfg.recaptchaSecret = s.RECAPTCHA_SECRET;
  if (s.POWERDOC_API_KEY) cfg.powerdoc.apiKey = s.POWERDOC_API_KEY;
  if (s.POWERDOC_ACCOUNT_TOKEN) cfg.powerdoc.accountToken = s.POWERDOC_ACCOUNT_TOKEN;
  if (s.POWERDOC_CALLBACK_TOKEN) cfg.powerdoc.callbackToken = s.POWERDOC_CALLBACK_TOKEN;
  if (s.WA_ACCESS_TOKEN) cfg.wa.token = s.WA_ACCESS_TOKEN;
  if (s.WA_PHONE_NUMBER_ID) cfg.wa.phoneNumberId = s.WA_PHONE_NUMBER_ID;
  if (o.mail_provider) settings.mail.provider = o.mail_provider;
  if (o.signature_provider) settings.signature.provider = o.signature_provider;
  if (o.powerdoc) Object.assign(settings.signature.powerdoc, o.powerdoc);
  if (o.signed_date_mode) settings.signature.signed_date_mode = o.signed_date_mode;
  if (o.signing_assets_sha256) settings.signing_assets_sha256 = o.signing_assets_sha256;
}
applyConnections();

/** Only HTTPS links on our own allow-listed origin may appear in messages. */
export function safeUrl(p: string) {
  const u = new URL(p, cfg.publicBase + '/');
  const allowed = new URL(cfg.publicBase);
  if (u.origin !== allowed.origin) throw new Error('URL not allow-listed');
  if (cfg.production && u.protocol !== 'https:') throw new Error('HTTPS required');
  return u.toString();
}
