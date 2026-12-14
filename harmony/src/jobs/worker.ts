// Job handlers. Order: review_mail · render_and_issue -> invite_email + invite_whatsapp ·
// verify_and_archive -> signed_admin_mail + client_thanks. Successors are enqueued only when the
// predecessor completes, which enforces the dependency order.
import { purgeOldDrafts } from '../lib/drafts.ts';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { cfg, settings } from '../config.ts';
import { pool, q, one, tx, audit } from '../lib/db.ts';
import { decrypt, encrypt, randomToken, sha256, tokenHash } from '../lib/crypto.ts';
import { ENUMS, reviewRows, formatValue } from '../lib/mapping.ts';
import { claim, complete, enqueue, fail, withSchedulerLock, Blocked, UnknownResult } from './queue.ts';
import { mailAdapter } from '../adapters/mail.ts';
import { providerTarget } from '../adapters/signature.ts';
import { whatsappAdapter, waPreconditions, WaBlocked } from '../adapters/whatsapp.ts';
import { signatureAdapter } from '../adapters/index.ts';
import { ProviderUnknownResult, type ProviderEvent } from '../adapters/signature.ts';
import { assetPaths, readFile, runPython, writeOnce, STORE, abs } from '../lib/storage.ts';
import { reviewMail, inviteMail, inviteNoticeMail, thanksMail, signedAdminMail, receiptMail } from '../lib/mailer.ts';
import { revisionData } from '../lib/apps.ts';

const OWNER = `${os.hostname()}:${process.pid}`;

async function appAndData(job: any) {
  const app = await one('SELECT * FROM applications WHERE id=$1', [job.application_id]);
  const rev = await revisionData(job.application_id, job.revision);
  return { app, data: rev!.data };
}

export async function newSecureLink(appId: string, envelopeId: string | null, purpose: 'sign' | 'signed_copy', ttlHours: number, meta: any = {}) {
  const token = randomToken(32);
  await q(`INSERT INTO secure_links(token_hash, application_id, envelope_id, purpose, expires_at, meta) VALUES ($1,$2,$3,$4, now() + make_interval(hours => $5), $6)`,
    [tokenHash(token), appId, envelopeId, purpose, ttlHours, JSON.stringify(meta)]);
  return token;
}

const handlers: Record<string, (job: any) => Promise<string | void>> = {
  async review_mail(job) {
    const { app, data } = await appAndData(job);
    const t = ENUMS.track[data.track];
    const m = reviewMail({ appId: app.id, rows: reviewRows(data), trackLabel: `${data.track} · ${t?.name_he || ''}`, key: job.dedupe_key, to: [job.recipient_id], clientName: data.full_name || [data.first_name, data.last_name].filter(Boolean).join(' '), receipt: app.id.slice(0, 8).toUpperCase() });
    const r = await mailAdapter().send(m);
    await q("UPDATE applications SET status='review', updated_at=now() WHERE id=$1 AND status='submitted'", [app.id]);
    return r.providerId;
  },

  async render_and_issue(job) {
    const approval = await one('SELECT * FROM approvals WHERE id=$1', [job.payload.approval_id]);
    if (!approval || approval.status !== 'active') throw new Blocked('approval_not_active');
    const app = await one('SELECT * FROM applications WHERE id=$1', [job.application_id]);
    if (app.current_revision !== approval.revision || app.version !== approval.app_version) throw new Blocked('version_changed_after_approval');
    const snap = decrypt(approval.snapshot_enc);
    let env = await one('SELECT * FROM envelopes WHERE approval_id=$1', [approval.id]);
    if (env && env.provider_envelope_id) {
      // already created on an earlier attempt -> just continue to the invitations
    } else {
      if (env && env.status === 'unknown') throw new UnknownResult('previous create has unknown outcome; check provider before retrying');
      await q("UPDATE applications SET status='preparing', updated_at=now() WHERE id=$1", [app.id]);
      // render the final (non-watermarked) document from the approved snapshot
      const a = assetPaths();
      const tmp = path.join(STORE, '_tmp', `${approval.id}.pdf`);
      fs.mkdirSync(path.dirname(tmp), { recursive: true, mode: 0o700 });
      const res = await runPython({ cmd: 'render', rendered: snap.rendered, out: tmp, overlay: { stamp: a.stamp, signature: a.signature, ...snap.overlay } });
      if (!res.ok) throw new Blocked('render_failed:' + JSON.stringify(res.errors).slice(0, 300));
      const pdf = fs.readFileSync(tmp); fs.rmSync(tmp);
      const stored = writeOnce(`${app.id}/issued-r${approval.revision}-${approval.id}.pdf`, pdf);
      await q(`INSERT INTO documents(application_id, revision, kind, storage_path, sha256, size_bytes, mime) VALUES ($1,$2,'issued',$3,$4,$5,'application/pdf')`,
        [app.id, approval.revision, stored.path, stored.sha256, stored.size]);
      if (!env) env = await one(`INSERT INTO envelopes(application_id, revision, approval_id, provider, anchors, issued_sha256) VALUES ($1,$2,$3,$4,$5,$6) RETURNING *`,
        [app.id, approval.revision, approval.id, signatureAdapter().name, JSON.stringify(res.anchors), stored.sha256]);
      const d = snap.data;
      try {
        const created = await signatureAdapter().createEnvelope({
          envelopeId: env.id, revision: approval.revision, pdf, anchors: res.anchors,
          client: { name: d.full_name, email: d.email, phone: d.mobile, lang: d.client_language },
          callbackUrl: `${cfg.publicBase}/harmony-api/webhooks/signature`, returnUrl: `${cfg.publicBase}/harmony-application/done.html`, externalRef: app.id.slice(0, 8),
        });
        await q("UPDATE envelopes SET provider_envelope_id=$2, signing_link_enc=$3, status='sent' WHERE id=$1", [env.id, created.providerEnvelopeId, encrypt({ link: created.signingLink })]);
      } catch (e: any) {
        if (e instanceof ProviderUnknownResult) { await q("UPDATE envelopes SET status='unknown' WHERE id=$1", [env.id]); throw new UnknownResult(e.message); }
        throw e;
      }
    }
    await q("UPDATE applications SET status='awaiting_signature', updated_at=now() WHERE id=$1", [app.id]);
    const envRow = await one('SELECT * FROM envelopes WHERE approval_id=$1', [approval.id]);
    await enqueue(pool, { app: app.id, rev: approval.revision, job: 'invite_email', channel: 'email', recipient: 'client', payload: { envelope_id: envRow.id } });
    await enqueue(pool, { app: app.id, rev: approval.revision, job: 'invite_whatsapp', channel: 'whatsapp', recipient: 'client', payload: { envelope_id: envRow.id } });
    await audit(pool, app.id, 'system', 'envelope_created', { envelope: envRow.id, provider: envRow.provider, issued_sha256: envRow.issued_sha256 });
    return envRow.provider_envelope_id;
  },

  async invite_email(job) {
    const { app, data } = await appAndData(job);
    const env = await liveEnvelope(job);
    const sa: any = signatureAdapter();
    const smsPlusMail = sa.sendsInvite && sa.name === 'powerdoc' && settings.signature.powerdoc?.provider_target === 'PhoneAndEmail' && providerTarget(data.mobile) === 'Phone';
    if (sa.sendsInvite && !smsPlusMail) {
      // PowerDoc already delivered the invitation to the client (send_mode=provider): we only tell Sivan, never a second client mail
      const to = settings.recipients.invite_cc || [];
      if (!to.length) return 'provider_sent_no_notice';
      const m = inviteNoticeMail({ appId: app.id, clientName: data.full_name, clientEmail: data.email, clientPhone: data.mobile,
        target: sa.name === 'powerdoc' ? providerTarget(data.mobile) : 'Email', to, key: job.dedupe_key });
      return (await mailAdapter().send(m)).providerId;
    }
    // link mode, or PowerDoc texted the link and the client also gets our own email (client = recipient, Sivan in copy)
    const token = await newSecureLink(app.id, env.id, 'sign', settings.links.sign_ttl_hours, { channel: 'email' });
    const m = inviteMail({ lang: data.client_language, firstName: data.first_name, gatewayPath: `/harmony-application/sign.html#t=${token}`, to: data.email,
      cc: settings.recipients.invite_cc, key: job.dedupe_key, demo: !mailAdapter().live || signatureAdapter().name === 'mock' });
    return (await mailAdapter().send(m)).providerId;
  },

  async invite_whatsapp(job) {
    const { app, data } = await appAndData(job);
    const env = await liveEnvelope(job);
    try { waPreconditions(app.wa_opt_in, data.client_language); }
    catch (e: any) { if (e instanceof WaBlocked) throw new Blocked('whatsapp:' + e.code); throw e; }
    // the number was typed by the client with WhatsApp consent; the link itself still requires an OTP at the gateway
    const wa = whatsappAdapter();
    // in production a demo WhatsApp adapter sends nothing: record that plainly instead of a "sent" result
    if (!wa.live && cfg.production) return 'skipped:whatsapp_not_connected';
    if (wa.live) { try { await wa.check(); } catch (e: any) { throw new Blocked('whatsapp:' + (e.code || e.message)); } }
    const token = await newSecureLink(app.id, env.id, 'sign', settings.links.sign_ttl_hours, { channel: 'whatsapp' });
    const r = await wa.sendInvite({ to: data.mobile, lang: data.client_language, firstName: data.first_name, buttonSuffix: `sign.html#t=${token}`, idempotencyKey: job.dedupe_key });
    return r.providerId;
  },

  async verify_and_archive(job) {
    const env = await one('SELECT * FROM envelopes WHERE id=$1', [job.payload.envelope_id]);
    if (!env) throw new Blocked('envelope_missing');
    if (env.status === 'verified') return 'already_verified';
    if (env.status === 'revoked') { await q("UPDATE applications SET manual_review='completed_after_revoke', updated_at=now() WHERE id=$1", [env.application_id]); throw new Blocked('envelope_revoked_manual_review'); }
    const approval = await one('SELECT * FROM approvals WHERE id=$1', [env.approval_id]);
    const app = await one('SELECT * FROM applications WHERE id=$1', [env.application_id]);
    if (approval.status !== 'active' || app.current_revision !== env.revision) throw new Blocked('stale_version');
    const snap = decrypt(approval.snapshot_enc);
    const ev: ProviderEvent = job.payload.event ? { ...job.payload.event, createdAt: new Date(job.payload.event.createdAt) } : ({ providerEnvelopeId: env.provider_envelope_id } as any);
    const adapter = signatureAdapter();
    const st = await adapter.verify(ev, Array.isArray(env.anchors) ? env.anchors : JSON.parse(env.anchors || '[]')); // callback alone is never proof
    const all14 = Array.from({ length: 14 }, (_, i) => i + 1).every((p) => st.signedPages.includes(p));
    if (st.status !== 'completed' || !all14) throw new Blocked(`not_fully_signed:${st.status}:${st.signedPages.length}/14`);
    if (st.signerEmail && st.signerEmail.toLowerCase() !== String(snap.data.email).toLowerCase()) throw new Blocked('signer_identity_mismatch');
    for (const p of st.signedPages) await q('INSERT INTO page_actions(envelope_id, page, action, at, source) VALUES ($1,$2,$3,now(),$4) ON CONFLICT DO NOTHING', [env.id, p, 'signed', adapter.name]);
    const { pdf, evidence } = await adapter.fetchSigned(ev);   // throws -> retry with backoff, no premature success
    const head = pdf.subarray(0, 5).toString(), tail = pdf.subarray(-1024).toString();
    if (head !== '%PDF-' || !tail.includes('%%EOF')) throw new Error('signed_pdf_incomplete');
    const pages = await pdfPages(pdf);
    if (pages < 14) throw new Error('signed_pdf_page_count:' + pages);
    const sha = sha256(pdf);
    const existing = await one("SELECT * FROM documents WHERE application_id=$1 AND kind='signed' AND revision=$2", [app.id, env.revision]);
    if (!existing) {
      const s = writeOnce(`${app.id}/signed-r${env.revision}-${env.id}.pdf`, pdf);
      await q(`INSERT INTO documents(application_id, revision, kind, storage_path, sha256, size_bytes, mime) VALUES ($1,$2,'signed',$3,$4,$5,'application/pdf')`, [app.id, env.revision, s.path, s.sha256, s.size]);
      if (evidence) {
        const e = writeOnce(`${app.id}/evidence-r${env.revision}-${env.id}.json`, evidence);
        await q(`INSERT INTO documents(application_id, revision, kind, storage_path, sha256, size_bytes, mime) VALUES ($1,$2,'evidence',$3,$4,$5,'application/json')`, [app.id, env.revision, e.path, e.sha256, e.size]);
      }
    }
    await tx(async (c) => {
      await c.query("UPDATE envelopes SET status='verified', signed_sha256=$2, completed_at=COALESCE(completed_at, now()) WHERE id=$1", [env.id, existing?.sha256 || sha]);
      await c.query("UPDATE approvals SET status='completed' WHERE id=$1", [approval.id]);
      await c.query("UPDATE applications SET status='signed_verified', updated_at=now() WHERE id=$1", [app.id]);
      for (const r of settings.recipients.signed_admin) await enqueue(c, { app: app.id, rev: env.revision, job: 'signed_admin_mail', channel: 'email', recipient: r, payload: { envelope_id: env.id } });
      await enqueue(c, { app: app.id, rev: env.revision, job: 'client_thanks', channel: 'email', recipient: 'client', payload: { envelope_id: env.id } });
      await audit(c, app.id, 'system', 'signature_verified', { envelope: env.id, signed_sha256: existing?.sha256 || sha, pages, signed_date: st.signedDate });
    });
    return sha;
  },

  async signed_admin_mail(job) {
    const { app, data } = await appAndData(job);
    const doc = await one("SELECT * FROM documents WHERE application_id=$1 AND kind='signed' AND revision=$2", [app.id, job.revision]);
    const pdf = readFile(doc.storage_path);
    if (sha256(pdf) !== doc.sha256) throw new Blocked('stored_signed_file_hash_mismatch');
    const secure = settings.mail.provider === 'mock' || settings.mail.attachment_channel_secure === true;
    let fallbackPath: string | undefined;
    if (!secure) {
      await audit(pool, app.id, 'system', 'blocker_secure_attachment_unavailable', {});
      fallbackPath = `/harmony-admin/#/applications/${app.id}/documents/${doc.id}`;
    }
    const m = signedAdminMail({ appId: app.id, clientName: data.full_name, sha256: doc.sha256, to: [job.recipient_id], key: job.dedupe_key,
      pdf: secure ? { name: `HARMONY-signed-${app.id.slice(0, 8)}.pdf`, content: pdf } : undefined, fallbackPath });
    const r = await mailAdapter().send(m);
    await maybeArchive(app.id, job.revision);
    return r.providerId;
  },

  async client_receipt(job) {
    const { app, data } = await appAndData(job);
    const lang = data.client_language === 'en' ? 'en' : 'he';
    const tr = ENUMS.track[data.track] || {};
    const m = receiptMail({ lang, firstName: data.first_name, receipt: app.id.slice(0, 8).toUpperCase(), project: formatValue('project', data.project, lang),
      track: `${data.track} · ${String(tr['name_' + lang] || '').split(' · ')[0]}`, amount: formatValue('amount', data.amount, lang),
      submittedIL: new Date(data._submitted_at_utc || app.created_at).toLocaleDateString('he-IL', { timeZone: 'Asia/Jerusalem' }), to: data.email, key: job.dedupe_key });
    return (await mailAdapter().send(m)).providerId;
  },

  async client_thanks(job) {
    const { app, data } = await appAndData(job);
    const env = await one('SELECT * FROM envelopes WHERE id=$1', [job.payload.envelope_id]);
    const token = await newSecureLink(app.id, env.id, 'signed_copy', settings.links.signed_copy_ttl_hours);
    // signed copy attached (the owner's choice) when the mail channel is TLS-capable; the protected link stays as a second way
    let pdf: { name: string; content: Buffer } | undefined;
    if (settings.mail.attach_signed_to_client !== false && (settings.mail.provider === 'mock' || settings.mail.attachment_channel_secure === true)) {
      const doc = await one("SELECT * FROM documents WHERE application_id=$1 AND kind='signed' AND revision=$2", [app.id, job.revision]);
      if (doc) { const content = readFile(doc.storage_path); if (sha256(content) !== doc.sha256) throw new Blocked('stored_signed_file_hash_mismatch'); pdf = { name: `HARMONY-${app.id.slice(0, 8).toUpperCase()}.pdf`, content }; }
    }
    const m = thanksMail({ lang: data.client_language, firstName: data.first_name, gatewayPath: `/harmony-application/sign.html#t=${token}`, to: data.email, key: job.dedupe_key, pdf });
    const r = await mailAdapter().send(m);
    await maybeArchive(app.id, job.revision);
    return r.providerId;
  },

  async reconcile(job) { await reconcileOpenEnvelopes(); return 'ok'; },
};

async function liveEnvelope(job: any) {
  const env = await one('SELECT * FROM envelopes WHERE id=$1', [job.payload.envelope_id]);
  if (!env || !['sent', 'partial'].includes(env.status)) throw new Blocked('envelope_not_open');
  return env;
}

async function maybeArchive(appId: string, rev: number) {
  const r = await one(`SELECT count(*)::int AS n FROM outbox WHERE application_id=$1 AND revision=$2 AND job IN ('signed_admin_mail','client_thanks') AND status<>'done'`, [appId, rev]);
  if (r.n <= 1) await q("UPDATE applications SET status='archived', updated_at=now() WHERE id=$1 AND status='signed_verified'", [appId]);
}

async function pdfPages(pdf: Buffer): Promise<number> {
  const tmp = path.join(STORE, '_tmp', `chk-${randomToken(6)}.pdf`);
  fs.mkdirSync(path.dirname(tmp), { recursive: true });
  fs.writeFileSync(tmp, pdf);
  try {
    const { execFileSync } = await import('node:child_process');
    return +execFileSync(cfg.python, ['-I', '-c', 'import pymupdf,sys\nd=pymupdf.open(sys.argv[1]);print(d.page_count if not d.is_encrypted else 0)', tmp]).toString().trim();
  } catch { return 0; } finally { fs.rmSync(tmp, { force: true }); }
}

/** Periodic reconciliation for lost webhooks (when the provider supports a status query). */
export async function reconcileOpenEnvelopes() {
  const adapter = signatureAdapter();
  const open = await q("SELECT * FROM envelopes WHERE status IN ('sent','partial') AND (last_checked_at IS NULL OR last_checked_at < now() - interval '1 minute')");
  for (const env of open) {
    const st = await adapter.status(env.provider_envelope_id).catch(() => null);
    await q('UPDATE envelopes SET last_checked_at=now() WHERE id=$1', [env.id]);
    if (!st) continue;
    if (st.status === 'completed') {
      await q("UPDATE envelopes SET status='completed', completed_at=COALESCE(completed_at, now()) WHERE id=$1", [env.id]);
      await enqueue(pool, { app: env.application_id, rev: env.revision, job: 'verify_and_archive', channel: 'provider', recipient: 'client', payload: { envelope_id: env.id } });
      await audit(pool, env.application_id, 'system', 'reconcile_found_completed', { envelope: env.id });
    } else if (st.status === 'partial' && env.status !== 'partial') {
      await q("UPDATE envelopes SET status='partial' WHERE id=$1", [env.id]);
      await q("UPDATE applications SET status='partial' WHERE id=$1 AND status='awaiting_signature'", [env.application_id]);
    } else if (['declined', 'expired'].includes(st.status)) {
      await q('UPDATE envelopes SET status=$2 WHERE id=$1', [env.id, st.status]);
      await q('UPDATE applications SET status=$2 WHERE id=$1', [env.application_id, st.status]);
    }
  }
}

/** One dispatch round: claim due jobs atomically and run them. Returns counts only (no client data). */
export async function dispatchOnce(limit = settings.jobs.batch) {
  const res = await withSchedulerLock(async () => {
    let ok = 0, failed = 0;
    const last = await one("SELECT value FROM settings WHERE key='last_reconcile'");
    if (!last || Date.now() - Date.parse(last.value) > settings.reconcile_minutes * 60000) {
      await q("INSERT INTO settings(key,value) VALUES ('last_reconcile', json_quote(now())) ON CONFLICT (key) DO UPDATE SET value=EXCLUDED.value");
      await reconcileOpenEnvelopes().catch(() => {});
      await purgeOldDrafts().catch(() => {});
    }
    const jobs = await claim(OWNER, limit);
    for (const job of jobs) {
      try {
        const ref = await handlers[job.job](job);
        await complete(job.id, OWNER, typeof ref === 'string' ? ref : undefined);
        ok++;
      } catch (e: any) {
        await fail(job, OWNER, e);
        failed++;
      }
    }
    return { ok, failed, claimed: jobs.length };
  });
  return res || { ok: 0, failed: 0, claimed: 0, skipped: 'another_scheduler_active' };
}
