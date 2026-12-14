// Admin API. Session cookie (HttpOnly, SameSite=Strict) + CSRF header + TOTP MFA.
import type { FastifyInstance, FastifyRequest } from 'fastify';
import fs from 'node:fs';
import path from 'node:path';
import { cfg, settings, PRIVATE_DIR, ROOT } from '../config.ts';
import { one, q, audit, pool } from '../lib/db.ts';
import { decrypt, randomToken, tokenHash, verifyPassword, verifyTotp, safeEqual } from '../lib/crypto.ts';
import { FIELDS, STEPS, ENUMS, COUNTRIES, ADMIN_EDITABLE, formatValue, MAPPING, BANKS_IL } from '../lib/mapping.ts';
import { HttpError, loadApp, currentData, revisionData, patchApplication, renderPreview, issue, revoke, issueBlockers, cancelApplication, purgeApplication } from '../lib/apps.ts';
import { readFile, STORE } from '../lib/storage.ts';
import { enqueue } from '../jobs/queue.ts';
import { newSecureLink } from '../jobs/worker.ts';
import { signatureAdapter } from '../adapters/index.ts';
import { rateLimit, sendError } from './common.ts';
import { listDrafts, getDraft, discardDraft } from '../lib/drafts.ts';
import { connectionStatus, setSecret, setSetting, testConnection, writeConnections } from '../lib/connections.ts';
import { assetPaths, assetsHash } from '../lib/storage.ts';
import { spawnSync } from 'node:child_process';
import { readConnections, mfaRequired } from '../config.ts';

const COOKIE = 'hsess';
const meOf = (u: any) => ({ email: u.email, name: u.display_name, role: u.role, can_issue: u.can_issue, staging: cfg.allowMock && !cfg.production, mfa_required: mfaRequired() });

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
      const tok = randomToken(32), csrf = randomToken(18), mfa = mfaRequired();
      await q(`INSERT INTO sessions(token_hash, user_id, csrf, ip, expires_at, mfa_ok) VALUES ($1,$2,$3,$4, now() + interval '8 hours', $5)`, [tokenHash(tok), u.id, csrf, req.ip, mfa ? 0 : 1]);
      reply.setCookie(COOKIE, tok, { path: '/harmony-api/', httpOnly: true, sameSite: 'strict', secure: cfg.production || cfg.publicBase.startsWith('https:'), maxAge: 8 * 3600 });
      if (!mfa) { await audit(pool, null, u.id, 'login', { mfa: false }, req.ip); return { csrf, mfa_required: false, user: meOf(u) }; }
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
      return { ok: true, user: meOf(user) };
    } catch (e) { return sendError(reply, e); }
  });

  app.post('/harmony-api/admin/logout', async (req: any, reply) => {
    const tok = req.cookies?.[COOKIE];
    if (tok) await q('DELETE FROM sessions WHERE token_hash=$1', [tokenHash(tok)]);
    reply.clearCookie(COOKIE, { path: '/harmony-api/' });
    return { ok: true };
  });

  app.get('/harmony-api/admin/me', async (req, reply) => {
    try { const { user } = await auth(req); return meOf(user); } catch (e) { return sendError(reply, e); }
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

  // ---- connections + signing assets (owner only: issuer with can_issue; a fresh TOTP code for every change) ------
  async function owner(req: any, change = false) {
    const a = await auth(req, { write: change });
    if (!a.user.can_issue) throw new HttpError(403, 'owner_only');
    if (change) {
      rateLimit(req, 'conn-change', 20, 15 * 60000);
      if (!mfaRequired()) return a;
      const code = String(req.body?.totp || req.headers['x-totp'] || '');
      if (!verifyTotp(decrypt(a.user.totp_secret_enc).secret, code)) throw new HttpError(401, 'bad_code');
    }
    return a;
  }
  app.get('/harmony-api/admin/connections', async (req, reply) => {
    try { await owner(req); const a = assetPaths(); return { ...connectionStatus(), assets: { stamp: fs.existsSync(a.stamp), signature: fs.existsSync(a.signature), real: !!settings.signing_assets_sha256 && (() => { try { return assetsHash() === settings.signing_assets_sha256; } catch { return false; } })() } }; }
    catch (e) { return sendError(reply, e); }
  });
  app.put('/harmony-api/admin/connections/secret', async (req: any, reply) => {
    try { const { user } = await owner(req, true); setSecret(String(req.body?.name), String(req.body?.value ?? '')); await audit(pool, null, user.id, 'connection_changed', { name: String(req.body?.name), cleared: !req.body?.value }); return connectionStatus(); }
    catch (e) { return sendError(reply, e); }
  });
  app.put('/harmony-api/admin/connections/setting', async (req: any, reply) => {
    try { const { user } = await owner(req, true); setSetting(String(req.body?.name), req.body?.value); await audit(pool, null, user.id, 'setting_changed', { name: String(req.body?.name), value: req.body?.value }); return connectionStatus(); }
    catch (e) { return sendError(reply, e); }
  });
  app.post('/harmony-api/admin/connections/test', async (req: any, reply) => {
    try { await owner(req); rateLimit(req, 'conn-test', 20, 10 * 60000); return await testConnection(String(req.body?.name)); }
    catch (e) { return sendError(reply, e); }
  });
  app.get('/harmony-api/admin/assets/:kind', async (req: any, reply) => {
    try {
      await owner(req);
      const p = (assetPaths() as any)[req.params.kind === 'stamp' ? 'stamp' : req.params.kind === 'signature' ? 'signature' : ''];
      if (!p || !fs.existsSync(p)) throw new HttpError(404, 'not_found');
      reply.header('cache-control', 'no-store').type('image/webp'); return fs.readFileSync(p);
    } catch (e) { return sendError(reply, e); }
  });
  /** Upload the real stamp or signature (PNG/JPG/WebP). Stored only in PRIVATE_DIR/assets; registered by SHA-256. */
  app.post('/harmony-api/admin/assets/:kind', async (req: any, reply) => {
    try {
      const kind = req.params.kind === 'stamp' ? 'stamp' : req.params.kind === 'signature' ? 'signature' : '';
      if (!kind) throw new HttpError(404, 'not_found');
      let buf: Buffer | null = null; let totp = '';
      for await (const part of req.parts({ limits: { fileSize: 6 * 1024 * 1024, files: 1, fields: 2 } })) {
        if (part.type === 'file') { buf = await part.toBuffer(); if (part.file.truncated) throw new HttpError(413, 'file_too_large'); }
        else if (part.fieldname === 'totp') totp = String(part.value);
      }
      req.body = { totp };
      const { user } = await owner(req, true);
      if (!buf) throw new HttpError(400, 'file_required');
      const isImg = buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) || (buf[0] === 0xff && buf[1] === 0xd8) || (buf.subarray(0, 4).toString() === 'RIFF' && buf.subarray(8, 12).toString() === 'WEBP');
      if (!isImg) throw new HttpError(415, 'unsupported_file');
      const dir = path.join(PRIVATE_DIR, 'assets'); fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
      const tmpIn = path.join(dir, `.upload-${randomToken(6)}`); fs.writeFileSync(tmpIn, buf, { mode: 0o600 });
      const target = (assetPaths() as any)[kind] as string;
      const out = target + '.new';
      const r = spawnSync(cfg.python, ['-I', path.join(ROOT, 'tools', 'convert_asset.py'), tmpIn, out], { encoding: 'utf8', timeout: 60000 });
      fs.rmSync(tmpIn, { force: true });
      if (r.status !== 0) { fs.rmSync(out, { force: true }); throw new HttpError(422, 'image_unreadable'); }
      if (fs.existsSync(target)) fs.copyFileSync(target, target + '.prev');
      fs.renameSync(out, target); fs.chmodSync(target, 0o600);
      // both real files present -> register their combined hash so issue is allowed with them (demo files never qualify)
      const cur = readConnections(); const uploaded = new Set([...(cur.settings.real_assets || []), kind]);
      cur.settings.real_assets = [...uploaded];
      if (uploaded.has('stamp') && uploaded.has('signature')) cur.settings.signing_assets_sha256 = assetsHash();
      writeConnections(cur);
      await audit(pool, null, user.id, 'signing_asset_uploaded', { kind, size: r.stdout.trim() });
      return { ok: true, size: r.stdout.trim(), registered: !!cur.settings.signing_assets_sha256 };
    } catch (e) { return sendError(reply, e); }
  });

  // ---- drafts: forms that were started but not submitted ------------------------------------------
  app.get('/harmony-api/admin/drafts', async (req, reply) => {
    try { await auth(req); return { items: await listDrafts() }; } catch (e) { return sendError(reply, e); }
  });
  app.get('/harmony-api/admin/drafts/:id', async (req: any, reply) => {
    try { const { user } = await auth(req); const d = await getDraft(req.params.id); await audit(pool, null, user.id, 'draft_viewed', { draft: d.id }); return d; } catch (e) { return sendError(reply, e); }
  });
  app.post('/harmony-api/admin/drafts/:id/discard', async (req: any, reply) => {
    try { const { user } = await auth(req, { write: true }); await discardDraft(String(req.params.id), user); return { discarded: true }; } catch (e) { return sendError(reply, e); }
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
      const actions = envs.length ? await q('SELECT envelope_id, page, action, at FROM page_actions WHERE envelope_id IN (SELECT value FROM json_each($1)) ORDER BY page', [envs.map((e: any) => e.id)]) : [];
      const jobs = await q('SELECT id, revision, job, channel, recipient_id, status, attempts, run_at, last_error, provider_ref, updated_at, done_at FROM outbox WHERE application_id=$1 ORDER BY id', [a.id]);
      const approvals = await q('SELECT id, revision, status, approved_at, approved_date_il, preview_hash FROM approvals WHERE application_id=$1 ORDER BY approved_at', [a.id]);
      const blockers = await issueBlockers(a, cur);
      await audit(pool, a.id, user.id, 'viewed', {}, req.ip);
      reply.header('cache-control', 'no-store');
      return { app: a, original: orig, current: cur, origin, history, documents: docs, envelopes: envs, page_actions: actions, jobs, approvals, blockers,
        signature_capabilities: signatureAdapter().capabilities, provider: signatureAdapter().name, en_preview: Object.fromEntries(Object.keys(FIELDS).filter((k) => FIELDS[k].format === 'text' && cur[k] && !(k === 'bank_name' && BANKS_IL[cur.bank_choice] && cur.bank_choice !== 'other')).map((k) => [k, formatValue(k, cur[k], 'en')])) };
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
          corrections: (await q('SELECT changed_keys, reason FROM revisions WHERE application_id=$1 AND rev>1 ORDER BY rev', [a.id])).map((r: any) => `${r.changed_keys.map((k: string) => k === '_en_overrides' ? 'איות באנגלית' : (FIELDS[k]?.labels.he || k)).join(', ')} · ${r.reason}`),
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

  /** Cancel a whole registration (owner). Keeps data and documents; blocks an open PowerDoc link. */
  app.post('/harmony-api/admin/applications/:id/cancel', async (req: any, reply) => {
    try { const { user, session } = await owner(req, true); return await cancelApplication(req.params.id, user, session, String(req.body?.reason || '')); }
    catch (e) { return sendError(reply, e); }
  });
  /** Permanently delete an application and its files (owner, typed reference as confirmation). */
  app.post('/harmony-api/admin/applications/:id/delete', async (req: any, reply) => {
    try { const { user } = await owner(req, true); return await purgeApplication(req.params.id, user, String(req.body?.reason || ''), String(req.body?.confirm || '')); }
    catch (e) { return sendError(reply, e); }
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

  // STAGING ONLY: view what the MOCK mail/WhatsApp adapters "sent" (nothing left the server). Disabled in production.
  app.get('/harmony-api/admin/applications/:id/mock-message/:jobId', async (req: any, reply) => {
    try {
      if (!cfg.allowMock || cfg.production) throw new HttpError(404, 'not_found');
      const { user } = await auth(req);
      const j = await one('SELECT provider_ref, job FROM outbox WHERE id=$1 AND application_id=$2', [+req.params.jobId || 0, req.params.id]);
      const ref = String(j?.provider_ref || '');
      if (!/^mock-(mail|wa)-\d+-[A-Za-z0-9_-]+$/.test(ref)) throw new HttpError(404, 'not_found');
      const dir = path.join(PRIVATE_DIR, 'outbox-mock');
      const meta = JSON.parse(fs.readFileSync(path.join(dir, ref + '.json'), 'utf8'));
      const esc = (s: any) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c] as string));
      let html: string;
      if (ref.startsWith('mock-mail-')) {
        html = fs.readFileSync(path.join(dir, ref + '.html'), 'utf8');
        for (const a of meta.attachments || []) {
          if (!a.cid) continue;
          const f = path.join(ROOT, 'mail', 'build', path.basename(a.filename));
          if (fs.existsSync(f)) html = html.split('cid:' + a.cid).join(`data:${a.contentType || 'image/png'};base64,${fs.readFileSync(f).toString('base64')}`);
        }
        const files = (meta.attachments || []).filter((a: any) => !a.cid).map((a: any) => a.filename).join(', ');
        html = `<div dir="rtl" style="font:13px/1.6 system-ui,sans-serif;background:#fff7e0;border-bottom:1px solid #e5d29a;padding:10px 16px">`
          + `<b>סביבת בדיקות · מייל דמו (לא נשלח בפועל)</b><br>אל: ${esc(meta.to.join(', '))}${meta.cc?.length ? ` · העתק: ${esc(meta.cc.join(', '))}` : ''}<br>נושא: ${esc(meta.subject)}${files ? `<br>קבצים מצורפים: ${esc(files)}` : ''}</div>` + html;
      } else {
        const link = cfg.publicBase + '/harmony-application/' + String(meta.button_url_suffix || '');
        html = `<!doctype html><meta charset="utf-8"><body dir="rtl" style="font:15px/1.6 system-ui,sans-serif;background:#e5ddd5;margin:0;padding:24px">`
          + `<div style="background:#fff7e0;padding:10px 14px;border-radius:8px;margin-bottom:16px"><b>סביבת בדיקות · הודעת WhatsApp דמו (לא נשלחה בפועל)</b><br>אל: ${esc(meta.to)} · תבנית: ${esc(meta.template?.name || meta.template)}</div>`
          + `<div style="background:#fff;max-width:360px;border-radius:10px;padding:14px;box-shadow:0 1px 2px #0002">שלום ${esc(meta.params?.[0])},<br>המסמך שלך מוכן לעיון ולחתימה.`
          + `<hr style="border:0;border-top:1px solid #eee"><a style="display:block;text-align:center;color:#128c7e;font-weight:600;text-decoration:none" href="${esc(link)}">${/(^|[_-])en($|[_-])/.test(String(meta.template?.language || meta.template?.lang || meta.template?.name || '')) ? 'Review and sign' : 'לעיון ולחתימה'}</a></div></body>`;
      }
      await audit(pool, req.params.id, user.id, 'mock_message_viewed', { job: j.job });
      reply.header('content-type', 'text/html; charset=utf-8').header('cache-control', 'no-store').header('x-content-type-options', 'nosniff')
        .header('content-security-policy', "default-src 'none'; img-src data:; style-src 'unsafe-inline'; sandbox allow-popups allow-popups-to-escape-sandbox allow-top-navigation-by-user-activation");
      return reply.send(html);
    } catch (e) { return sendError(reply, e); }
  });

  app.get('/harmony-api/admin/applications/:id/audit', async (req: any, reply) => {
    try {
      await auth(req);
      const rows = await q('SELECT e.id, e.actor, e.action, e.at, e.details_enc, u.display_name AS actor_name FROM audit_events e LEFT JOIN users u ON u.id = e.actor WHERE e.application_id=$1 ORDER BY e.id', [req.params.id]);
      return rows.map((r: any) => ({ id: r.id, actor: r.actor, actor_name: r.actor_name || null, action: r.action, at: r.at, details: r.details_enc ? decrypt(r.details_enc) : null }));
    } catch (e) { return sendError(reply, e); }
  });
}
void newSecureLink;
