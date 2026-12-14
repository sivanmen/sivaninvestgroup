// Drafts: the answers a client entered so far, saved each time a step is completed.
// The browser holds a random draft token; the server stores only its hash. Answers are encrypted (AES-256-GCM).
// A draft never starts the signing flow: it is only visible to admins until the client submits.
import { settings } from '../config.ts';
import { one, q, audit, pool } from './db.ts';
import { decrypt, encrypt, randomToken, tokenHash } from './crypto.ts';
import { STEPS, sanitizeClientData } from './mapping.ts';
import { HttpError } from './apps.ts';

const MAX_JSON = 48 * 1024;
const TOKEN_RE = /^[A-Za-z0-9_-]{30,60}$/;

function clean(input: any) {
  const data = sanitizeClientData(input && typeof input === 'object' ? input : {});
  delete data.passport_file;                       // files are never part of a draft
  for (const [k, v] of Object.entries(data)) if (typeof v === 'string' && v.length > 1000) data[k] = v.slice(0, 1000);
  if (JSON.stringify(data).length > MAX_JSON) throw new HttpError(413, 'draft_too_large');
  return data;
}
function stepInfo(n: unknown) {
  const i = Math.max(1, Math.min(STEPS.length, Math.floor(Number(n) || 1)));
  return { last_step: i, last_step_id: STEPS[i - 1].id };
}

export async function createDraft(body: any, captchaScore: number | null, ip: string) {
  const data = clean(body.data);
  if (!data.first_name && !data.last_name && !data.email && !data.mobile) throw new HttpError(422, 'draft_empty');
  const token = randomToken(32);
  const s = stepInfo(body.step);
  const lang = body.lang === 'en' ? 'en' : 'he';
  const r = await one(`INSERT INTO drafts(token_hash, data_enc, lang, last_step, last_step_id, steps_total, captcha_score) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`,
    [tokenHash(token), encrypt(data), lang, s.last_step, s.last_step_id, STEPS.length, captchaScore]);
  await audit(pool, null, 'client', 'draft_created', { draft: r.id, step: s.last_step }, ip);
  return { token };
}

async function openDraft(token: string) {
  if (!TOKEN_RE.test(token)) throw new HttpError(404, 'draft_not_found');
  const d = await one('SELECT * FROM drafts WHERE token_hash=$1', [tokenHash(token)]);
  if (!d || d.status !== 'open') throw new HttpError(404, 'draft_not_found');
  return d;
}

/** Later steps: merge the new answers into the saved ones. The step counter only moves forward. */
export async function updateDraft(token: string, body: any) {
  const d = await openDraft(token);
  const data = { ...decrypt(d.data_enc), ...clean(body.data) };
  if (JSON.stringify(data).length > MAX_JSON) throw new HttpError(413, 'draft_too_large');
  const s = stepInfo(body.step);
  const step = Math.max(d.last_step, s.last_step);
  await q(`UPDATE drafts SET data_enc=$2, lang=$3, last_step=$4, last_step_id=$5, updated_at=now() WHERE id=$1`,
    [d.id, encrypt(data), body.lang === 'en' ? 'en' : d.lang, step, STEPS[step - 1].id]);
  return { saved: true };
}

export async function markDraftSubmitted(token: string | undefined, applicationId: string) {
  if (!token || !TOKEN_RE.test(token)) return;
  await q(`UPDATE drafts SET status='submitted', application_id=$2, updated_at=now() WHERE token_hash=$1 AND status='open'`, [tokenHash(token), applicationId]);
}

export async function listDrafts() {
  const rows = await q(`SELECT * FROM drafts WHERE status='open' ORDER BY updated_at DESC LIMIT 300`);
  return rows.map((r: any) => {
    const d = decrypt(r.data_enc);
    return { id: r.id, name: [d.first_name, d.last_name].filter(Boolean).join(' ') || d.full_name || '', email: d.email || '', mobile: d.mobile || '',
      lang: r.lang, last_step: r.last_step, last_step_id: r.last_step_id, steps_total: r.steps_total, project: d.project || '', amount: d.amount || '', track: d.track || '',
      created_at: r.created_at, updated_at: r.updated_at };
  });
}

export async function getDraft(id: string) {
  if (!/^[0-9a-f-]{36}$/.test(id)) throw new HttpError(404, 'not_found');
  const r = await one('SELECT * FROM drafts WHERE id=$1', [id]);
  if (!r) throw new HttpError(404, 'not_found');
  return { id: r.id, status: r.status, lang: r.lang, last_step: r.last_step, last_step_id: r.last_step_id, steps_total: r.steps_total,
    application_id: r.application_id, captcha_score: r.captcha_score, created_at: r.created_at, updated_at: r.updated_at, data: decrypt(r.data_enc) };
}

export async function discardDraft(id: string, user: any) {
  const r = await one(`UPDATE drafts SET status='discarded', data_enc=$2, updated_at=now() WHERE id=$1 AND status='open' RETURNING id`, [id, encrypt({})]);
  if (!r) throw new HttpError(404, 'not_found');
  await audit(pool, null, user.id, 'draft_discarded', { draft: id });
}

/** Retention: answers of drafts that were never submitted are erased after N days (default 60). */
export async function purgeOldDrafts() {
  const days = Number(settings.drafts?.retention_days) || 60;
  await q(`UPDATE drafts SET status='discarded', data_enc=$1, updated_at=now() WHERE status='open' AND updated_at < now() - make_interval(days => $2)`, [encrypt({}), days]);
  await q(`DELETE FROM drafts WHERE status<>'open' AND updated_at < now() - make_interval(days => $1)`, [days]);
}
