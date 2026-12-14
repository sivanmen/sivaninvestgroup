// Database layer: SQLite (node:sqlite, built into Node 22.13+/24) in WAL mode, one file under PRIVATE_DIR.
// Chosen because the production host (shared JetServer/CloudLinux) has no PostgreSQL; SQLite is multi-process
// safe (file locks + busy_timeout) and needs no server. The SQL in the code base is written in a small
// PostgreSQL-like dialect that translate() maps to SQLite ($1 params, now(), casts, intervals, FOR UPDATE).
import { DatabaseSync } from 'node:sqlite';
import { AsyncLocalStorage } from 'node:async_hooks';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { cfg } from '../config.ts';
import { encrypt } from './crypto.ts';

const file = cfg.databaseUrl.replace(/^sqlite:(\/\/)?/, '');
fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
const db = new DatabaseSync(file);
try { fs.chmodSync(file, 0o600); } catch { /* best effort */ }
db.exec('PRAGMA journal_mode=WAL; PRAGMA busy_timeout=15000; PRAGMA foreign_keys=ON; PRAGMA synchronous=NORMAL;');

const iso = (ms = Date.now()) => new Date(ms).toISOString();   // 2026-12-13T19:16:12.608Z: sortable as text
db.function('now_ts', { deterministic: false }, () => iso());
db.function('now_plus', { deterministic: false }, (secs: any) => iso(Date.now() + Number(secs) * 1000));
db.function('gen_random_uuid', { deterministic: false }, () => crypto.randomUUID());

const UNIT: Record<string, number> = { sec: 1, secs: 1, second: 1, seconds: 1, min: 60, mins: 60, minute: 60, minutes: 60, hour: 3600, hours: 3600, day: 86400, days: 86400 };
const cache = new Map<string, string>();
/** PostgreSQL-flavoured SQL -> SQLite. Only the constructs this code base uses. */
export function translate(sql: string) {
  let s = cache.get(sql);
  if (s) return s;
  s = sql
    .replace(/\bnow\(\)/g, 'now_ts()')
    .replace(/now_ts\(\)\s*([+-])\s*make_interval\(\s*(\w+)\s*=>\s*([^)]+)\)/g, (_m, op, u, v) => `now_plus(${op === '-' ? '-' : ''}(${v}) * ${UNIT[u]})`)
    .replace(/now_ts\(\)\s*([+-])\s*interval\s*'(\d+)\s*(\w+)'/g, (_m, op, n, u) => `now_plus(${op === '-' ? '-' : ''}${+n * UNIT[u]})`)
    .replace(/::(int|integer|bigint|text|uuid|jsonb|numeric)\b/g, '')
    .replace(/\s+FOR UPDATE( SKIP LOCKED)?/g, '')
    .replace(/\$(\d+)/g, '?$1');
  if (/make_interval|interval '|::|jsonb_|ANY\(/.test(s)) throw new Error('untranslatable SQL: ' + sql.slice(0, 120));
  cache.set(sql, s);
  return s;
}

const JSON_COLS = new Set(['overlay', 'anchors', 'payload', 'meta', 'value', 'changed_keys']);
const BOOL_COLS = new Set(['can_issue', 'mfa_enabled', 'disabled', 'mfa_ok', 'wa_opt_in', 'signature_ok', 'immutable']);
const isTimeCol = (k: string) => k === 'at' || /_at$|_until$/.test(k);

function param(v: any) {
  if (v === undefined || v === null) return null;
  if (typeof v === 'boolean') return v ? 1 : 0;
  if (v instanceof Date) return v.toISOString();
  if (Buffer.isBuffer(v) || v instanceof Uint8Array || typeof v === 'number' || typeof v === 'bigint' || typeof v === 'string') return v;
  return JSON.stringify(v);   // arrays / objects -> JSON text
}
function row(r: any) {
  for (const k of Object.keys(r)) {
    const v = r[k];
    if (v instanceof Uint8Array) r[k] = Buffer.from(v.buffer, v.byteOffset, v.byteLength);
    else if (v === null) continue;
    else if (JSON_COLS.has(k) && typeof v === 'string') { try { r[k] = JSON.parse(v); } catch { /* plain text */ } }
    else if (BOOL_COLS.has(k)) r[k] = !!v;
    else if (isTimeCol(k) && typeof v === 'string') r[k] = new Date(v);
  }
  return r;
}

const maxParam = new Map<string, number>();
function run(text: string, params: any[] = []) {
  const sql = translate(text);
  let n = maxParam.get(sql);
  if (n === undefined) { n = Math.max(0, ...[...sql.matchAll(/\?(\d+)/g)].map((m) => +m[1])); maxParam.set(sql, n); }
  return (db.prepare(sql).all(...params.slice(0, n).map(param)) as any[]).map(row);
}

// One connection per process: serialise statements and keep a transaction's statements together.
const inTx = new AsyncLocalStorage<boolean>();
let chain: Promise<unknown> = Promise.resolve();
function exclusive<T>(fn: () => Promise<T> | T): Promise<T> {
  if (inTx.getStore()) return Promise.resolve().then(fn);
  const p = chain.then(fn, fn);
  chain = p.then(() => undefined, () => undefined);
  return p;
}

export async function q<T = any>(text: string, params: any[] = []): Promise<T[]> {
  return exclusive(() => run(text, params)) as Promise<T[]>;
}
export async function one<T = any>(text: string, params: any[] = []): Promise<T | undefined> {
  return (await q<T>(text, params))[0];
}

export type Client = { query: (t: string, p?: any[]) => Promise<{ rows: any[]; rowCount: number }> };
const client: Client = { query: async (t, p) => { const rows = run(t, p); return { rows, rowCount: rows.length }; } };

/** BEGIN IMMEDIATE takes the write lock up front (other processes wait via busy_timeout). */
export async function tx<T>(fn: (c: Client) => Promise<T>): Promise<T> {
  return exclusive(() => inTx.run(true, async () => {
    db.exec('BEGIN IMMEDIATE');
    try { const r = await fn(client); db.exec('COMMIT'); return r; }
    catch (e) { try { db.exec('ROLLBACK'); } catch { /* already rolled back */ } throw e; }
  }));
}

/** pg.Pool-shaped facade used by scripts and audit(pool, ...). */
export const pool = {
  query: async (t: string, p?: any[]) => { const rows = await q(t, p); return { rows, rowCount: rows.length }; },
  exec: async (sqlText: string) => exclusive(() => db.exec(sqlText)),
  end: async () => { try { db.close(); } catch { /* closed */ } },
};

type Exec = { query: (t: string, p?: any[]) => Promise<any> };

export async function audit(dbx: Exec, applicationId: string | null, actor: string, action: string, details?: any, ip?: string) {
  await dbx.query('INSERT INTO audit_events(application_id, actor, action, details_enc, ip) VALUES ($1,$2,$3,$4,$5)',
    [applicationId, actor, action, details === undefined ? null : encrypt(details), ip || null]);
}

export async function getSetting(key: string, fallback: any = null) {
  const r = await one('SELECT value FROM settings WHERE key=$1', [key]);
  return r ? r.value : fallback;
}
export async function setSetting(key: string, value: any) {
  await q('INSERT INTO settings(key,value) VALUES ($1,$2) ON CONFLICT (key) DO UPDATE SET value=EXCLUDED.value, updated_at=now()', [key, JSON.stringify(value)]);
}
