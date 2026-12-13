// Runtime configuration: secrets from env (server only), settings from Config.json.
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
  wa: { phoneNumberId: env.WA_PHONE_NUMBER_ID || '', token: env.WA_ACCESS_TOKEN || '' },
  powerdoc: {
    apiKey: env.POWERDOC_API_KEY || '',
    accountToken: env.POWERDOC_ACCOUNT_TOKEN || '',
    callbackToken: env.POWERDOC_CALLBACK_TOKEN || '',
  },
  testClock: env.HARMONY_TEST_CLOCK === '1',
};
if (cfg.dataKey.length !== 32) throw new Error('DATA_KEY must be 32 bytes (base64)');

/** Only HTTPS links on our own allow-listed origin may appear in messages. */
export function safeUrl(p: string) {
  const u = new URL(p, cfg.publicBase + '/');
  const allowed = new URL(cfg.publicBase);
  if (u.origin !== allowed.origin) throw new Error('URL not allow-listed');
  if (cfg.production && u.protocol !== 'https:') throw new Error('HTTPS required');
  return u.toString();
}
