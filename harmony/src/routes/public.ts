// Public client API: form schema, contact verification, submission, protected signing gateway.
import type { FastifyInstance } from 'fastify';
import fs from 'node:fs';
import { cfg, settings } from '../config.ts';
import { one, q, audit, pool } from '../lib/db.ts';
import { decrypt, otpCode, randomToken, tokenHash, safeEqual } from '../lib/crypto.ts';
import { formSchema, sanitizeClientData } from '../lib/mapping.ts';
import { EMAIL_RE, PHONE_RE } from '../../public/shared/rules.js';
import { submitApplication, HttpError, currentData, loadApp } from '../lib/apps.ts';
import { createDraft, updateDraft, markDraftSubmitted } from '../lib/drafts.ts';
import { verifyCaptcha } from '../lib/recaptcha.ts';
import { mailAdapter } from '../adapters/mail.ts';
import { whatsappAdapter } from '../adapters/whatsapp.ts';
import { codeMail } from '../lib/mailer.ts';
import { signatureAdapter } from '../adapters/index.ts';
import { readFile } from '../lib/storage.ts';
import { rateLimit, sendError, maskPhone } from './common.ts';

const MAX_UPLOAD = 8 * 1024 * 1024;
const MIME_OK: Record<string, string> = { '%PDF': 'application/pdf', '\x89PNG': 'image/png', '\xff\xd8\xff': 'image/jpeg' };
function sniff(buf: Buffer) {
  const s = buf.subarray(0, 4).toString('latin1');
  if (s.startsWith('%PDF')) return 'application/pdf';
  if (s.startsWith('\x89PNG')) return 'image/png';
  if (s.startsWith('\xff\xd8\xff')) return 'image/jpeg';
  return null;
}
void MIME_OK;

/** Deliver a one-time code. In mock mode the code is returned to the caller ONLY outside production (demo). */
async function deliverCode(channel: 'email' | 'phone', target: string, lang: 'he' | 'en', code: string) {
  if (channel === 'email') {
    const r = await mailAdapter().send(codeMail({ lang, code, to: target, key: 'code:' + randomToken(8) }));
    return r.mode === 'mock';
  }
  const wa = whatsappAdapter();
  if (!wa.live) return true; // mock: nothing leaves the server
  // live: approved authentication template "sivan_otp" (exists in the WABA) via the official API
  throw new HttpError(503, 'phone_channel_unavailable');
}

/** Gateway OTP channel: WhatsApp only when live and the number was verified; otherwise the client's own email. */
function otpChannel(appRow: any): 'phone' | 'email' { return appRow.phone_verified_at && whatsappAdapter().live ? 'phone' : 'email'; }
function maskEmail(e: string) { const [u, d] = String(e || '').split('@'); return u && d ? `${u.slice(0, 2)}${'•'.repeat(Math.max(1, u.length - 2))}@${d}` : ''; }

export default async function publicRoutes(app: FastifyInstance) {
  app.get('/harmony-api/form-schema', async (req, reply) => {
    reply.header('cache-control', 'public, max-age=300');
    return { ...formSchema(), staging: cfg.allowMock && !cfg.production,
      recaptcha_site_key: settings.recaptcha?.enabled === false ? '' : (settings.recaptcha?.site_key || ''),
      analytics: { google_tag_id: settings.analytics?.google_tag_id || '' } };
  });

  // ---- drafts: answers saved on every completed step (before submit) ---------------------------
  app.post('/harmony-api/drafts', async (req: any, reply) => {
    try {
      rateLimit(req, 'draft-new', 6, 10 * 60000);
      const b: any = req.body || {};
      const c = await verifyCaptcha(b.captcha, 'harmony_start', req.ip);
      return reply.code(201).send(await createDraft(b, c.score ?? null, req.ip));
    } catch (e) { return sendError(reply, e); }
  });
  app.put('/harmony-api/drafts/:token', async (req: any, reply) => {
    try {
      rateLimit(req, 'draft-save', 60, 10 * 60000);
      return await updateDraft(String(req.params.token), req.body || {});
    } catch (e) { return sendError(reply, e); }
  });

  // ---- contact verification -------------------------------------------------------------
  app.post('/harmony-api/contact/start', async (req, reply) => {
    try {
      rateLimit(req, 'contact', 8, 10 * 60000);
      const b: any = req.body || {};
      const channel = b.channel === 'phone' ? 'phone' : 'email';
      const target = channel === 'email' ? String(b.target || '').trim().toLowerCase() : String(b.target || '').replace(/[\s\-()]/g, '');
      if (channel === 'email' ? !EMAIL_RE.test(target) : !PHONE_RE.test(target)) throw new HttpError(422, 'invalid_target');
      const code = otpCode();
      const row = await one(`INSERT INTO phone_checks(phone_hash, code_hash, expires_at) VALUES ($1,$2, now() + make_interval(mins => $3)) RETURNING id`,
        [tokenHash(target), tokenHash(code), settings.links.otp_ttl_minutes]);
      const mock = await deliverCode(channel, target, b.lang === 'en' ? 'en' : 'he', code);
      return { id: row.id, ...(mock && !cfg.production ? { demo_code: code } : {}) };
    } catch (e) { return sendError(reply, e); }
  });

  app.post('/harmony-api/contact/confirm', async (req, reply) => {
    try {
      rateLimit(req, 'contact-confirm', 20, 10 * 60000);
      const b: any = req.body || {};
      const row = await one('SELECT * FROM phone_checks WHERE id=$1', [String(b.id || '').slice(0, 36)]);
      if (!row || row.verified_at || new Date(row.expires_at) < new Date() || row.attempts >= settings.links.otp_max_attempts) throw new HttpError(410, 'code_expired');
      await q('UPDATE phone_checks SET attempts=attempts+1 WHERE id=$1', [row.id]);
      if (!safeEqual(tokenHash(String(b.code || '').trim()), row.code_hash)) throw new HttpError(422, 'code_invalid');
      const proof = randomToken(24);
      await q('UPDATE phone_checks SET verified_at=now(), proof_hash=$2 WHERE id=$1', [row.id, tokenHash(proof)]);
      return { proof };
    } catch (e) { return sendError(reply, e); }
  });

  // ---- submission ------------------------------------------------------------------------
  app.post('/harmony-api/applications', async (req, reply) => {
    try {
      rateLimit(req, 'submit', 5, 10 * 60000);
      let payload: any = null; let passport: { buf: Buffer; mime: string } | null = null; let captcha = ''; let draft = '';
      for await (const part of (req as any).parts({ limits: { fileSize: MAX_UPLOAD, files: 1, fields: 6 } })) {
        if (part.type === 'file' && part.fieldname === 'passport') {
          const buf = await part.toBuffer();
          if (part.file.truncated) throw new HttpError(413, 'file_too_large');
          const mime = sniff(buf);
          if (!mime) throw new HttpError(415, 'unsupported_file');
          passport = { buf, mime };
        } else if (part.type === 'field' && part.fieldname === 'payload') {
          payload = JSON.parse(String(part.value));
        } else if (part.type === 'field' && part.fieldname === 'captcha') captcha = String(part.value).slice(0, 4000);
        else if (part.type === 'field' && part.fieldname === 'draft') draft = String(part.value).slice(0, 80);
      }
      if (!payload) throw new HttpError(400, 'payload_required');
      const idem = String(req.headers['idempotency-key'] || '');
      await verifyCaptcha(captcha, 'harmony_submit', req.ip);
      const r = await submitApplication(payload, passport, idem, req.ip);
      await markDraftSubmitted(draft, r.id);
      // receipt only: no application data echoed back
      return reply.code(r.duplicate ? 200 : 201).send({ received: true, receipt: r.id.slice(0, 8).toUpperCase() });
    } catch (e) { return sendError(reply, e); }
  });

  // ---- protected gateway (links in mails/WhatsApp) -----------------------------------------
  async function linkFor(token: string) {
    if (!/^[A-Za-z0-9_-]{30,60}$/.test(token)) throw new HttpError(404, 'link_invalid');
    const l = await one('SELECT * FROM secure_links WHERE token_hash=$1', [tokenHash(token)]);
    if (!l || l.revoked_at || new Date(l.expires_at) < new Date()) throw new HttpError(410, 'link_expired');
    return l;
  }

  // GET never consumes anything (safe for mail scanners)
  app.get('/harmony-api/gateway/:token', async (req: any, reply) => {
    try {
      rateLimit(req, 'gw', 60, 60000);
      const l = await linkFor(req.params.token);
      const appRow = await loadApp(l.application_id);
      const data = await currentData(appRow);
      reply.header('cache-control', 'no-store');
      const ch = otpChannel(appRow);
      return { purpose: l.purpose, lang: data.client_language, channel: ch, phone_hint: ch === 'phone' ? maskPhone(data.mobile) : maskEmail(data.email), phone_verified: true };
    } catch (e) { return sendError(reply, e); }
  });

  app.post('/harmony-api/gateway/:token/otp', async (req: any, reply) => {
    try {
      rateLimit(req, 'gw-otp', 5, 10 * 60000);
      const l = await linkFor(req.params.token);
      const appRow = await loadApp(l.application_id);
      const data = await currentData(appRow);
      const code = otpCode();
      await q('UPDATE secure_links SET otp_hash=$2, otp_expires_at=now() + make_interval(mins => $3), otp_attempts=0 WHERE id=$1', [l.id, tokenHash(code), settings.links.otp_ttl_minutes]);
      // to the client's own mobile (live WhatsApp + verified number) or the client's own email; never to the CC'd mailbox
      const ch = otpChannel(appRow);
      const mock = await deliverCode(ch, ch === 'phone' ? data.mobile : data.email, data.client_language, code);
      await audit(pool, l.application_id, 'client', 'gateway_otp_sent', { purpose: l.purpose, channel: ch }, req.ip);
      return { sent: true, ...(mock && !cfg.production ? { demo_code: code } : {}) };
    } catch (e) { return sendError(reply, e); }
  });

  app.post('/harmony-api/gateway/:token/verify', async (req: any, reply) => {
    try {
      rateLimit(req, 'gw-verify', 15, 10 * 60000);
      const l = await linkFor(req.params.token);
      if (!l.otp_hash || new Date(l.otp_expires_at) < new Date() || l.otp_attempts >= settings.links.otp_max_attempts) throw new HttpError(410, 'code_expired');
      await q('UPDATE secure_links SET otp_attempts=otp_attempts+1 WHERE id=$1', [l.id]);
      if (!safeEqual(tokenHash(String(req.body?.code || '').trim()), l.otp_hash)) throw new HttpError(422, 'code_invalid');
      await q('UPDATE secure_links SET verified_at=now(), otp_hash=NULL WHERE id=$1', [l.id]);
      // possession of the code proves the channel it was sent to
      const vApp = await loadApp(l.application_id);
      if (otpChannel(vApp) === 'phone') await q('UPDATE applications SET phone_verified_at=COALESCE(phone_verified_at, now()) WHERE id=$1', [vApp.id]);
      else await q('UPDATE applications SET email_verified_at=COALESCE(email_verified_at, now()) WHERE id=$1', [vApp.id]);
      await audit(pool, l.application_id, 'client', 'gateway_verified', { purpose: l.purpose }, req.ip);
      reply.header('cache-control', 'no-store');
      if (l.purpose === 'sign') {
        const env = await one('SELECT * FROM envelopes WHERE id=$1', [l.envelope_id]);
        if (!env || !['sent', 'partial'].includes(env.status)) throw new HttpError(410, 'envelope_closed');
        const link = decrypt(env.signing_link_enc).link;   // provider link revealed only after verification
        return { redirect: link };
      }
      // signed copy: short-lived single-use download ticket
      const dl = randomToken(24);
      await q(`UPDATE secure_links SET meta = json_set(meta, '$.dl_hash', $2, '$.dl_exp', now() + interval '5 minutes') WHERE id=$1`, [l.id, tokenHash(dl)]);
      return { download: `/harmony-api/gateway/${req.params.token}/download/${dl}` };
    } catch (e) { return sendError(reply, e); }
  });

  app.get('/harmony-api/gateway/:token/download/:dl', async (req: any, reply) => {
    try {
      const l = await linkFor(req.params.token);
      const m = l.meta || {};
      if (l.purpose !== 'signed_copy' || !m.dl_hash || !safeEqual(m.dl_hash, tokenHash(req.params.dl)) || Date.parse(m.dl_exp) < Date.now()) throw new HttpError(410, 'download_expired');
      await q(`UPDATE secure_links SET meta = json_remove(meta, '$.dl_hash') WHERE id=$1`, [l.id]);  // single use
      const doc = await one("SELECT * FROM documents WHERE application_id=$1 AND kind='signed' ORDER BY created_at DESC LIMIT 1", [l.application_id]);
      if (!doc) throw new HttpError(404, 'not_found');
      await audit(pool, l.application_id, 'client', 'signed_copy_downloaded', {}, req.ip);
      reply.header('content-type', 'application/pdf').header('content-disposition', 'attachment; filename="HARMONY-signed.pdf"').header('cache-control', 'no-store');
      return reply.send(readFile(doc.storage_path));
    } catch (e) { return sendError(reply, e); }
  });
}
void sanitizeClientData; void fs; void signatureAdapter;
