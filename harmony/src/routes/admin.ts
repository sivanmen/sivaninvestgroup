// Admin API. Session cookie (HttpOnly, SameSite=Strict) + CSRF header + TOTP MFA.
import type { FastifyInstance, FastifyRequest } from 'fastify';
import fs from 'node:fs';
import path from 'node:path';
import { cfg, settings } from '../config.ts';
import { one, q, audit, pool } from '../lib/db.ts';
import { decrypt, randomToken, tokenHash, verifyPassword, verifyTotp, safeEqual } from '../lib/crypto.ts';
import { FIELDS, STEPS, ENUMS, COUNTRIES, ADMIN_EDITABLE, formatValue, MAPPING } from '../lib/mapping.ts';
import { HttpError, loadApp, currentData, revisionData, patchApplication, renderPreview, issue, revoke, issueBlockers } from '../lib/apps.ts';
import { readFile, STORE } from '../lib/storage.ts';
import { enqueue } from '../jobs/queue.ts';
import { newSecureLink } from '../jobs/worker.ts';
import { signatureAdapter } from '../adapters/index.ts';
import { rateLimit, sendError } from './common.ts';

const COOKIE = 'hsess';

async function auth(req: FastifyRequest, { write = false, mfa = true } = {}) {
  const tok = (req as any).cookies?.[COOKIE];
  if (!tok) throw new HttpError(401, 'login_required');
  const s = await one('SELECT * FROM sessions WHERE token_hash=$1 AND expires_at > now()', [tokenHash(tok)]);
  if (!s) throw new HttpError(401, 'login_required');
  const user = await one('SELECT * FROM users WHERE id=$1 AND NOT disabled', [s.user_id]);
  if (!user) throw new HttpError(401, 'login_required');
  if (mfa && !s.mfa_ok) throw new HttpError(401, 'mfa_required');
  if (req.method !== 'GET' && !safeEqual(String(req.headers['x-csrf'] || ''), s.csrf)) throw new HttpError(403, 'csrf');
  if (write && user.role === 'viewer') throw new HttpError(403, 'read_only');
  return { user, session: s };
}

export default async function adminRoutes(app: FastifyInstance) {
  app.post('/harmony-api/admin/login', async (req: any, reply) => {
    try {
      rateLimit(req, 'login', 10, 15 * 60000);
      const { email, password } = req.body || {};
      const u = await one('SELECT * FROM users WHERE email=$1 AND NOT disabled', [String(email || '').toLowerCase()]);
      if (!u || !verifyPassword(String(password || ''), u.password_hash)) { await audit(pool, null, 'anon', 'login_failed', { email: String(email || '').slice(0, 80) }, req.ip); throw new HttpError(401, 'bad_credentials'); }
      const tok = randomToken(32), csrf = randomToken(18);
      await q(`INSERT INTO sessions(token_hash, user_id, csrf, ip, expires_at) VALUES ($1,$2,$3,$4, now() + interval '8 hours')`, [tokenHash(tok), u.id, csrf, req.ip]);
      reply.setCookie(COOKIE, tok, { path: '/harmony-api/', httpOnly: true, sameSite: 'strict', secure: cfg.production, maxAge: 8 * 3600 });
      return { csrf, mfa_required: true, mfa_enabled: u.mfa_enabled };
    } catch (e) { return sendError(reply, e); }
  });

  app.post('/harmony-api/admin/mfa', async (req: any, reply) => {
    try {
      rateLimit(req, 'mfa', 10, 15 * 60000);
      const { user, session } = await auth(req, { mfa: false });
      if (!user.mfa_enabled || !user.totp_secret_enc) throw new HttpError(403, 'mfa_not_enrolled');
      if (!verifyTotp(decrypt(user.totp_secret_enc).secret, String(req.body?.code || ''))) throw new HttpError(401, 'bad_code');
      await q('UPDATE sessions SET mfa_ok=true WHERE token_hash=$1', [session.token_hash]);
      await audit(pool, null, user.id, 'login', {}, req.ip);
      return { ok: true, user: { email: user.email, name: user.display_name, role: user.role, can_issue: user.can_issue } };
    } catch (e) { return sendError(reply, e); }
  });

  app.post('/harmony-api/admin/logout', async (req: any, reply) => {
    const tok = req.cookies?.[COOKIE];
    if (tok) await q('DELETE FROM sessions WHERE token_hash=$1', [tokenHash(tok)]);
    reply.clearCookie(COOKIE, { path: '/harmony-api/' });
    return { ok: true };
  });

  app.get('/harmony-api/admin/me', async (req, reply) => {
    try { const { user } = await auth(req); return { email: user.email, name: user.display_name, role: user.role, can_issue: user.can_issue }; } catch (e) { return sendError(reply, e); }
  });

  app.get('/harmony-api/admin/schema', async (req, reply) => {
    try { await auth(req); return { fields: FIELDS, steps: STEPS, enums: ENUMS, countries: COUNTRIES, editable: [...ADMIN_EDITABLE], template: MAPPING.template, officer: settings.officer }; } catch (e) { return sendError(reply, e); }
  });

  app.get('/harmony-api/admin/applications', async (req, reply) => {
    try {
      await auth(req);
      const rows = await q(`SELECT a.*, r.data_enc FROM applications a JOIN revisions r ON r.application_id=a.id AND r.rev=a.current_revision ORDER BY a.submitted_at DESC LIMIT 200`);
      const dead = await one("SELECT count(*)::int AS n FROM outbox WHERE status IN ('dead','unknown')");
      return {
        alerts: { dead_or_unknown_jobs: dead.n },
        items: rows.map((r: any) => { const d = decrypt(r.data_enc); return { id: r.id, status: r.status, track: r.track, lang: r.client_language, name: d.full_name, amount: d.amount, submitted_at: r.submitted_at, updated_at: r.updated_at, version: r.version, manual_review: r.manual_review }; }),
      };
    } catch (e) { return sendError(reply, e); }
  });

  app.get('/harmony-api/admin/applications/:id', async (req: any, reply) => {
    try {
      const { user } = await auth(req);
      const a = await loadApp(req.params.id);
      const orig = (await revisionData(a.id, 1))!.data;
      const cur = await currentData(a);
      const revs = await q('SELECT rev, source, changed_keys, change_enc, reason, created_by, created_at FROM revisions WHERE application_id=$1 ORDER BY rev', [a.id]);
      // origin of each value: last revision that changed it
      const origin: Record<string, any> = {};
      for (const r of revs) for (const k of r.changed_keys) origin[k] = { rev: r.rev, source: r.source, at: r.created_at };
      const history = revs.filter((r: any) => r.rev > 1).map((r: any) => ({ rev: r.rev, at: r.created_at, reason: r.reason, keys: r.changed_keys, detail: r.change_enc ? decrypt(r.change_enc) : null }));
      const docs = await q('SELECT id, revision, kind, sha256, size_bytes, mime, created_at FROM documents WHERE application_id=$1 ORDER BY created_at', [a.id]);
      const envs = await q('SELECT id, revision, provider, provider_envelope_id, status, created_at, completed_at, revoked_at, issued_sha256, signed_sha256 FROM envelopes WHERE application_id=$1 ORDER BY created_at', [a.id]);
      const actions = envs.length ? await q('SELECT envelope_id, page, action, at FROM page_actions WHERE envelope_id = ANY($1) ORDER BY page', [envs.map((e: any) => e.id)]) : [];
      const jobs = await q('SELECT id, revision, job, channel, recipient_id, status, attempts, run_at, last_error, provider_ref, updated_at, done_at FROM outbox WHERE application_id=$1 ORDER BY id', [a.id]);
      const approvals = await q('SELECT id, revision, status, approved_at, approved_date_il, preview_hash FROM approvals WHERE application_id=$1 ORDER BY approved_at', [a.id]);
      const blockers = await issueBlockers(a, cur);
      await audit(pool, a.id, user.id, 'viewed', {}, req.ip);
      reply.header('cache-control', 'no-store');
      return { app: a, original: orig, current: cur, origin, history, documents: docs, envelopes: envs, page_actions: actions, jobs, approvals, blockers,
        signature_capabilities: signatureAdapter().capabilities, provider: signatureAdapter().name, en_preview: Object.fromEntries(Object.keys(FIELDS).filter((k) => FIELDS[k].format === 'text' && cur[k]).map((k) => [k, formatValue(k, cur[k], 'en')])) };
    } catch (e) { return sendError(reply, e); }
  });

  app.patch('/harmony-api/admin/applications/:id', async (req: any, reply) => {
    try {
      const { user } = await auth(req, { write: true });
      const ifMatch = parseInt(String(req.headers['if-match'] || '').replace(/"/g, ''), 10);
      if (!Number.isFinite(ifMatch)) throw new HttpError(428, 'if_match_required');
      const r = await patchApplication(req.params.id, user, req.body || {}, ifMatch);
      reply.header('etag', `"${r.version}"`);
      return r;
    } catch (e) { return sendError(reply, e); }
  });

  app.post('/harmony-api/admin/applications/:id/preview', async (req: any, reply) => {
    try {
      const { user } = await auth(req);
      const a = await loadApp(req.params.id);
      const pv = await renderPreview(a, req.body?.overlay);
      await audit(pool, a.id, user.id, 'preview', { preview_hash: pv.preview_hash });
      const blockers = await issueBlockers(a, pv.data);
      for (const e of (pv.errors || [])) if (e.code === 'FIELD_OVERFLOW') blockers.push({ code: 'field_overflow', detail: `${e.target} (p.${e.page}): ${e.msg}` });
      const env = await one(`SELECT 1 FROM approvals WHERE application_id=$1 AND status='active'`, [a.id]);
      const d = pv.data;
      return {
        preview_hash: pv.preview_hash, version: a.version, revision: a.current_revision, pages: pv.pages, errors: pv.errors, overlay: pv.overlay, blockers, already_issued: !!env,
        pngs: (pv.pngs || []).map((p: string, i: number) => `/harmony-api/admin/applications/${a.id}/preview/page/${i + 1}?r=${a.current_revision}&h=${pv.preview_hash.slice(0, 8)}`),
        confirm: { recipient: d.email, phone: d.mobile, project: formatValue('project', d.project, 'he'), amount: formatValue('amount', d.amount, 'he'), track: `${d.track} · ${ENUMS.track[d.track]?.name_he}`,
          terms: ['fixed_rate', 'months', 'fee_pct', 'option_until', 'property_id', 'purchase_price', 'seller'].filter((k) => d[k]).map((k) => `${FIELDS[k].labels.he}: ${formatValue(k, d[k], 'he')}`),
          corrections: (await q('SELECT changed_keys, reason FROM revisions WHERE application_id=$1 AND rev>1 ORDER BY rev', [a.id])).map((r: any) => `${r.changed_keys.join(', ')} · ${r.reason}`),
          wa_opt_in: a.wa_opt_in },
      };
    } catch (e) { return sendError(reply, e); }
  });

  app.get('/harmony-api/admin/applications/:id/preview/page/:n', async (req: any, reply) => {
    try {
      await auth(req);
      const a = await loadApp(req.params.id);
      const n = Math.max(1, Math.min(14, parseInt(req.params.n, 10) || 1));
      const p = path.join(STORE, '_preview', a.id, String(a.current_revision), 'png', `page-${String(n).padStart(2, '0')}.png`);
      if (!fs.existsSync(p)) throw new HttpError(404, 'render_preview_first');
      reply.header('content-type', 'image/png').header('cache-control', 'no-store');
      return reply.send(fs.readFileSync(p));
    } catch (e) { return sendError(reply, e); }
  });

  app.get('/harmony-api/admin/applications/:id/preview.pdf', async (req: any, reply) => {
    try {
      await auth(req);
      const a = await loadApp(req.params.id);
      const p = path.join(STORE, '_preview', a.id, String(a.current_revision), 'preview.pdf');
      if (!fs.existsSync(p)) throw new HttpError(404, 'render_preview_first');
      reply.header('content-type', 'application/pdf').header('content-disposition', 'inline; filename="HARMONY-preview.pdf"').header('cache-control', 'no-store');
      return reply.send(fs.readFileSync(p));
    } catch (e) { return sendError(reply, e); }
  });

  app.post('/harmony-api/admin/applications/:id/issue', async (req: any, reply) => {
    try {
      const { user, session } = await auth(req, { write: true });
      const r = await issue(req.params.id, user, session, req.body || {}, String(req.headers['idempotency-key'] || ''));
      return reply.code(r.duplicate ? 200 : 202).send(r);
    } catch (e) { return sendError(reply, e); }
  });

  app.post('/harmony-api/admin/applications/:id/revoke', async (req: any, reply) => {
    try {
      const { user, session } = await auth(req, { write: true });
      if (!req.body?.reason) throw new HttpError(422, 'reason_required');
      return await revoke(req.params.id, user, session, String(req.body.reason));
    } catch (e) { return sendError(reply, e); }
  });

  /** Re-send a still-valid link for the SAME envelope (fully audited). */
  app.post('/harmony-api/admin/applications/:id/resend', async (req: any, reply) => {
    try {
      const { user } = await auth(req, { write: true });
      const a = await loadApp(req.params.id);
      const env = await one("SELECT * FROM envelopes WHERE application_id=$1 AND status IN ('sent','partial') ORDER BY created_at DESC LIMIT 1", [a.id]);
      if (!env) throw new HttpError(409, 'no_open_envelope');
      const channel = req.body?.channel === 'whatsapp' ? 'whatsapp' : 'email';
      const n = (await one('SELECT count(*)::int AS n FROM outbox WHERE application_id=$1 AND job=$2', [a.id, channel === 'email' ? 'invite_email' : 'invite_whatsapp'])).n;
      await enqueue(pool, { app: a.id, rev: env.revision, job: channel === 'email' ? 'invite_email' : 'invite_whatsapp', channel, recipient: `client#resend${n}`, payload: { envelope_id: env.id } });
      await audit(pool, a.id, user.id, 'resend_requested', { channel, envelope: env.id });
      return { queued: true };
    } catch (e) { return sendError(reply, e); }
  });

  /** Retry a blocked/dead/unknown job after the cause was fixed (explicit admin action). */
  app.post('/harmony-api/admin/jobs/:jobId/retry', async (req: any, reply) => {
    try {
      const { user } = await auth(req, { write: true });
      const j = await one("UPDATE outbox SET status='pending', run_at=now(), attempts=0, updated_at=now() WHERE id=$1 AND status IN ('blocked','dead','unknown','failed') RETURNING application_id, job", [+req.params.jobId]);
      if (!j) throw new HttpError(409, 'not_retryable');
      await audit(pool, j.application_id, user.id, 'job_retry', { job: j.job });
      return { ok: true };
    } catch (e) { return sendError(reply, e); }
  });

  app.get('/harmony-api/admin/applications/:id/documents/:docId', async (req: any, reply) => {
    try {
      const { user } = await auth(req);
      const doc = await one('SELECT * FROM documents WHERE id=$1 AND application_id=$2', [req.params.docId, req.params.id]);
      if (!doc) throw new HttpError(404, 'not_found');
      await audit(pool, doc.application_id, user.id, 'document_viewed', { kind: doc.kind });
      reply.header('content-type', doc.mime).header('content-disposition', `inline; filename="${doc.kind}-${doc.id.slice(0, 8)}.${doc.mime.split('/')[1]}"`)
        .header('cache-control', 'no-store').header('x-content-type-options', 'nosniff').header('content-security-policy', "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; sandbox");
      return reply.send(readFile(doc.storage_path));
    } catch (e) { return sendError(reply, e); }
  });

  app.get('/harmony-api/admin/applications/:id/audit', async (req: any, reply) => {
    try {
      await auth(req);
      const rows = await q('SELECT id, actor, action, at, details_enc FROM audit_events WHERE application_id=$1 ORDER BY id', [req.params.id]);
      return rows.map((r: any) => ({ id: r.id, actor: r.actor, action: r.action, at: r.at, details: r.details_enc ? decrypt(r.details_enc) : null }));
    } catch (e) { return sendError(reply, e); }
  });
}
void newSecureLink;
