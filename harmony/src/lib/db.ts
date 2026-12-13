import pg from 'pg';
import { cfg } from '../config.ts';
import { encrypt } from './crypto.ts';

export const pool = new pg.Pool({ connectionString: cfg.databaseUrl, max: 10 });

export async function q<T = any>(text: string, params: any[] = []): Promise<T[]> {
  const r = await pool.query(text, params);
  return r.rows as T[];
}
export async function one<T = any>(text: string, params: any[] = []): Promise<T | undefined> {
  return (await q<T>(text, params))[0];
}

export async function tx<T>(fn: (c: pg.PoolClient) => Promise<T>): Promise<T> {
  const c = await pool.connect();
  try {
    await c.query('BEGIN');
    const r = await fn(c);
    await c.query('COMMIT');
    return r;
  } catch (e) {
    await c.query('ROLLBACK').catch(() => {});
    throw e;
  } finally {
    c.release();
  }
}

type Exec = { query: (t: string, p?: any[]) => Promise<any> };

export async function audit(db: Exec, applicationId: string | null, actor: string, action: string, details?: any, ip?: string) {
  await db.query('INSERT INTO audit_events(application_id, actor, action, details_enc, ip) VALUES ($1,$2,$3,$4,$5)',
    [applicationId, actor, action, details === undefined ? null : encrypt(details), ip || null]);
}

export async function getSetting(key: string, fallback: any = null) {
  const r = await one('SELECT value FROM settings WHERE key=$1', [key]);
  return r ? r.value : fallback;
}
export async function setSetting(key: string, value: any) {
  await q('INSERT INTO settings(key,value) VALUES ($1,$2) ON CONFLICT (key) DO UPDATE SET value=EXCLUDED.value, updated_at=now()', [key, JSON.stringify(value)]);
}
