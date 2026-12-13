// Outbox queue: unique dedupe key, atomic claim with lease (one UPDATE ... RETURNING under SQLite's write lock),
// exponential backoff, blocked/dead states, and a single scheduler guaranteed by a leased row in `locks`.
import { pool, q, audit } from '../lib/db.ts';
import { settings } from '../config.ts';

export type JobName = 'review_mail' | 'client_receipt' | 'render_and_issue' | 'invite_email' | 'invite_whatsapp' | 'verify_and_archive' | 'signed_admin_mail' | 'client_thanks' | 'reconcile';
type Exec = { query: (t: string, p?: any[]) => Promise<any> };

export function dedupeKey(app: string, rev: number, job: string, channel: string, recipient: string) {
  return [app, rev, job, channel, recipient].join('|');
}

export async function enqueue(db: Exec, o: { app: string; rev: number; job: JobName; channel: string; recipient: string; payload?: any; runAt?: Date }) {
  const key = dedupeKey(o.app, o.rev, o.job, o.channel, o.recipient);
  const r = await db.query(
    `INSERT INTO outbox(application_id, revision, job, channel, recipient_id, dedupe_key, payload, run_at, max_attempts)
     VALUES ($1,$2,$3,$4,$5,$6,$7,COALESCE($8, now()),$9) ON CONFLICT (dedupe_key) DO NOTHING RETURNING id`,
    [o.app, o.rev, o.job, o.channel, o.recipient, key, JSON.stringify(o.payload || {}), o.runAt || null, settings.jobs.max_attempts]);
  return r.rows?.[0]?.id ?? null; // null = already queued (no duplicates)
}

export async function claim(owner: string, limit: number) {
  return q(
    `UPDATE outbox SET status='running', lease_owner=$1, lease_until=now() + make_interval(secs => $3), attempts=attempts+1, updated_at=now()
     WHERE id IN (
       SELECT id FROM outbox
       WHERE (status='pending' AND run_at <= now()) OR (status='running' AND lease_until < now())
       ORDER BY run_at, id LIMIT $2 FOR UPDATE SKIP LOCKED)
     RETURNING *`, [owner, limit, settings.jobs.lease_seconds]);
}

export async function complete(id: number, owner: string, providerRef?: string) {
  await q(`UPDATE outbox SET status='done', done_at=now(), updated_at=now(), provider_ref=COALESCE($3, provider_ref), last_error=NULL, lease_owner=NULL, lease_until=NULL
           WHERE id=$1 AND lease_owner=$2`, [id, owner, providerRef || null]);
}

export class Blocked extends Error { code: string; constructor(code: string) { super('BLOCKED: ' + code); this.code = code; } }
export class UnknownResult extends Error {}

export async function fail(job: any, owner: string, err: any) {
  const msg = String(err?.message || err).slice(0, 500);
  if (err instanceof Blocked || msg.startsWith('BLOCKED')) {
    await q(`UPDATE outbox SET status='blocked', last_error=$3, updated_at=now(), lease_owner=NULL, lease_until=NULL WHERE id=$1 AND lease_owner=$2`, [job.id, owner, msg]);
    await audit(pool, job.application_id, 'system', 'job_blocked', { job: job.job, channel: job.channel, reason: msg });
    return 'blocked';
  }
  if (err instanceof UnknownResult) {
    // provider outcome unknown: never blind-retry; mark for check-before-retry
    await q(`UPDATE outbox SET status='unknown', last_error=$3, updated_at=now(), lease_owner=NULL, lease_until=NULL WHERE id=$1 AND lease_owner=$2`, [job.id, owner, msg]);
    await audit(pool, job.application_id, 'system', 'job_unknown_result', { job: job.job, reason: msg });
    return 'unknown';
  }
  if (job.attempts >= job.max_attempts) {
    await q(`UPDATE outbox SET status='dead', last_error=$3, updated_at=now(), lease_owner=NULL, lease_until=NULL WHERE id=$1 AND lease_owner=$2`, [job.id, owner, msg]);
    await audit(pool, job.application_id, 'system', 'job_dead_alert', { job: job.job, channel: job.channel, reason: msg });
    return 'dead';
  }
  const steps: number[] = settings.jobs.backoff_seconds;
  const delay = steps[Math.min(job.attempts - 1, steps.length - 1)];
  await q(`UPDATE outbox SET status='pending', run_at=now() + make_interval(secs => $4), last_error=$3, updated_at=now(), lease_owner=NULL, lease_until=NULL
           WHERE id=$1 AND lease_owner=$2`, [job.id, owner, msg, delay]);
  return 'retry';
}

/** Run fn only if this process holds the single global scheduler lock. */
export async function withSchedulerLock<T>(fn: () => Promise<T>): Promise<T | null> {
  const owner = `${process.pid}-${Math.random().toString(36).slice(2)}`;
  const got = await q(`INSERT INTO locks(name, owner, until) VALUES ('scheduler', $1, now() + interval '300 seconds')
    ON CONFLICT (name) DO UPDATE SET owner=EXCLUDED.owner, until=EXCLUDED.until WHERE locks.until < now() RETURNING owner`, [owner]);
  if (got[0]?.owner !== owner) return null;   // another process holds a live lease
  try { return await fn(); } finally { await q("DELETE FROM locks WHERE name='scheduler' AND owner=$1", [owner]); }
}
