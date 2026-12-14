// Application lifecycle service: submit, edit (versioned), preview, issue, revoke.
import fs from 'node:fs';
import path from 'node:path';
import { cfg, settings, PRIVATE_DIR } from '../config.ts';
import { one, q, tx, audit } from './db.ts';
import { decrypt, encrypt, sha256, stableStringify, randomToken, tokenHash } from './crypto.ts';
import { MAPPING, FIELDS, CONTENT_VERSION, ADMIN_EDITABLE, buildRendered, dataHash, israelDate, readiness, sanitizeClientData, validateData, CTX } from './mapping.ts';
import { checkFormat } from '../../public/shared/rules.js';
import { assetPaths, assetsAreReal, assetsHash, runPython, writeOnce, writeScratch, STORE } from './storage.ts';
import { enqueue } from '../jobs/queue.ts';
import { signatureAdapter } from '../adapters/index.ts';

export class HttpError extends Error {
  status: number; code: string; extra: any;
  constructor(status: number, code: string, extra: any = {}) { super(code); this.status = status; this.code = code; this.extra = extra; }
}

const DECLARATION_KEYS = new Set(['us_citizen', 'us_tax', 'green_card', 'us_person', 'tax_1_country', 'tax_1_tin', 'tax_1_reason', 'tax_2_country', 'tax_2_tin', 'tax_2_reason',
  'wealth', 'purpose', 'transfer_source', 'pep', 'pep_details', 'nominate', 'beneficiary_count']);
const isDecl = (k: string) => DECLARATION_KEYS.has(k) || k.startsWith('beneficiary_');

export async function loadApp(id: string) {
  if (!/^[0-9a-f-]{36}$/.test(id)) throw new HttpError(404, 'not_found');
  const app = await one('SELECT * FROM applications WHERE id=$1', [id]);
  if (!app) throw new HttpError(404, 'not_found');
  return app;
}
export async function revisionData(appId: string, rev: number) {
  const r = await one('SELECT * FROM revisions WHERE application_id=$1 AND rev=$2', [appId, rev]);
  return r ? { row: r, data: decrypt(r.data_enc) } : null;
}
export async function currentData(app: any) { return (await revisionData(app.id, app.current_revision))!.data; }

// ---- contact verification (client-initiated, in the form) ------------------------------------
export async function verifyContactProof(target: string, proof: string | undefined) {
  if (!proof) return false;
  const r = await one('SELECT * FROM phone_checks WHERE proof_hash=$1 AND phone_hash=$2 AND verified_at IS NOT NULL AND verified_at > now() - interval \'2 hours\'', [tokenHash(proof), tokenHash(target)]);
  return !!r;
}

// ---- submit ---------------------------------------------------------------------------------------
export async function submitApplication(input: any, passport: { buf: Buffer; mime: string } | null, idemKey: string, ip: string) {
  const data = sanitizeClientData(input);
  if (!['he', 'en'].includes(data.client_language)) data.client_language = 'he';
  const errors = validateData({ ...data, passport_file: passport ? 'pending' : '' }, 'submit');
  if (Object.keys(errors).length) throw new HttpError(422, 'validation', { errors });
  if (!idemKey || !/^[A-Za-z0-9_-]{16,80}$/.test(idemKey)) throw new HttpError(400, 'idempotency_key_required');

  const existing = await one('SELECT id FROM applications WHERE submit_idempotency_key=$1', [idemKey]);
  if (existing) return { id: existing.id, duplicate: true };

  const emailOk = await verifyContactProof(data.email, input.email_proof);
  const phoneOk = await verifyContactProof(data.mobile, input.phone_proof);

  return tx(async (c) => {
    const ins = await c.query(`INSERT INTO applications(track, client_language, content_version, wa_opt_in, wa_opt_in_at, email_verified_at, phone_verified_at, submit_idempotency_key)
      VALUES ($1,$2,$3,$4,CASE WHEN $4 THEN now() END, CASE WHEN $5 THEN now() END, CASE WHEN $6 THEN now() END, $7) ON CONFLICT (submit_idempotency_key) DO NOTHING RETURNING id`,
      [data.track, data.client_language, CONTENT_VERSION, !!data.wa_opt_in, emailOk, phoneOk, idemKey]);
    if (!ins.rows.length) { const e = await c.query('SELECT id FROM applications WHERE submit_idempotency_key=$1', [idemKey]); return { id: e.rows[0].id, duplicate: true }; }
    const id = ins.rows[0].id;
    let passportId = '';
    if (passport) {   // optional upload
      const doc = writeOnce(`${id}/passport-${randomToken(8)}.${passport.mime === 'application/pdf' ? 'pdf' : passport.mime === 'image/png' ? 'png' : 'jpg'}`, passport.buf);
      const d = await c.query(`INSERT INTO documents(application_id, revision, kind, storage_path, sha256, size_bytes, mime) VALUES ($1,1,'passport',$2,$3,$4,$5) RETURNING id`,
        [id, doc.path, doc.sha256, doc.size, passport.mime]);
      passportId = d.rows[0].id;
    }
    const full = { ...data, passport_file: passportId, _submitted_at_utc: new Date().toISOString(), _consents: { decl_accuracy: data.decl_accuracy, decl_understanding: data.decl_understanding, decl_privacy: data.decl_privacy, decl_esign: data.decl_esign, wa_opt_in: !!data.wa_opt_in, at_utc: new Date().toISOString(), content_version: CONTENT_VERSION } };
    await c.query(`INSERT INTO revisions(application_id, rev, source, data_enc, data_hash, created_by) VALUES ($1,1,'client',$2,$3,'client')`, [id, encrypt(full), dataHash(full)]);
    for (const r of settings.recipients.internal_review) await enqueue(c, { app: id, rev: 1, job: 'review_mail', channel: 'email', recipient: r });
    await enqueue(c, { app: id, rev: 1, job: 'client_receipt', channel: 'email', recipient: 'client' });   // "we received your form" to the client only
    await audit(c, id, 'client', 'submitted', { content_version: CONTENT_VERSION, email_verified: emailOk, phone_verified: phoneOk }, ip);
    return { id, duplicate: false };
  });
}

// ---- admin edit ----------------------------------------------------------------------------------
export async function patchApplication(id: string, user: any, body: any, ifMatch: number) {
  return tx(async (c) => {
    const app = (await c.query('SELECT * FROM applications WHERE id=$1 FOR UPDATE', [id])).rows[0];
    if (!app) throw new HttpError(404, 'not_found');
    if (app.version !== ifMatch) throw new HttpError(409, 'version_conflict', { current_version: app.version });
    const active = (await c.query("SELECT id FROM approvals WHERE application_id=$1 AND status='active'", [id])).rows[0];
    if (active) throw new HttpError(409, 'revoke_required');
    if (['signed_verified', 'archived'].includes(app.status)) throw new HttpError(409, 'signed_is_final');
    const cur = decrypt((await c.query('SELECT data_enc FROM revisions WHERE application_id=$1 AND rev=$2', [id, app.current_revision])).rows[0].data_enc);
    const changes = body.changes || {};
    const next = { ...cur };
    const diff: Record<string, { from: any; to: any }> = {};
    const errors: Record<string, string> = {};
    for (const [k, raw] of Object.entries(changes)) {
      if (!ADMIN_EDITABLE.has(k)) { errors[k] = 'not_editable'; continue; }
      let v: any = raw;
      if (typeof v === 'string') v = v.normalize('NFC').trim();
      if (FIELDS[k]?.format === 'email' && typeof v === 'string') v = v.toLowerCase();
      if (FIELDS[k]?.format === 'phone' && typeof v === 'string') v = v.replace(/[\s\-()]/g, '');
      const e = checkFormat(FIELDS[k].format, v, CTX);
      if (e) { errors[k] = e; continue; }
      if (stableStringify(cur[k] ?? null) !== stableStringify(v ?? null)) { diff[k] = { from: cur[k] ?? null, to: v }; next[k] = v; }
    }
    // separately approved English spellings (no invented transliteration)
    if (body.en_overrides) {
      const ov = { ...(cur._en_overrides || {}) };
      for (const [k, o] of Object.entries<any>(body.en_overrides)) {
        if (!FIELDS[k] || FIELDS[k].format !== 'text') { errors['en:' + k] = 'not_overridable'; continue; }
        if (o === null) { delete ov[k]; continue; }
        if (!/^[A-Za-z0-9 .,'()\-\/&]{0,120}$/.test(o.value || '')) { errors['en:' + k] = 'latin_only'; continue; }
        ov[k] = { value: String(o.value || ''), approved: !!o.approved, by: user.id, at: new Date().toISOString() };
      }
      if (stableStringify(ov) !== stableStringify(cur._en_overrides || {})) { diff._en_overrides = { from: cur._en_overrides || {}, to: ov }; next._en_overrides = ov; }
    }
    if (Object.keys(errors).length) throw new HttpError(422, 'validation', { errors });
    if (!Object.keys(diff).length) return { version: app.version, revision: app.current_revision, changed: [] };
    if (!body.reason || String(body.reason).trim().length < 3) throw new HttpError(422, 'reason_required');
    const declChanged = Object.keys(diff).filter(isDecl);
    if (declChanged.length) next._reconfirm = [...new Set([...(cur._reconfirm || []), ...declChanged])];
    if (next.track !== app.track && diff.track) { /* track switch: conditional fields recomputed by "effective" at render time */ }
    const rev = app.current_revision + 1;
    await c.query(`INSERT INTO revisions(application_id, rev, source, data_enc, data_hash, changed_keys, change_enc, reason, created_by) VALUES ($1,$2,'admin',$3,$4,$5,$6,$7,$8)`,
      [id, rev, encrypt(next), dataHash(next), Object.keys(diff), encrypt({ diff, by: user.email, at: new Date().toISOString(), reason: body.reason }), String(body.reason).slice(0, 500), user.id]);
    const resetEmail = 'email' in diff, resetPhone = 'mobile' in diff;
    await c.query(`UPDATE applications SET current_revision=$2, version=version+1, track=$3, status=CASE WHEN status IN ('submitted','revoked','failed','declined','expired') THEN 'review' ELSE status END,
                   email_verified_at=CASE WHEN $4 THEN NULL ELSE email_verified_at END, phone_verified_at=CASE WHEN $5 THEN NULL ELSE phone_verified_at END, updated_at=now() WHERE id=$1`,
      [id, rev, next.track, resetEmail, resetPhone]);
    await audit(c, id, user.id, 'edited', { keys: Object.keys(diff), reason: body.reason, contact_reverify: resetEmail || resetPhone });
    return { version: app.version + 1, revision: rev, changed: Object.keys(diff) };
  });
}

// ---- preview / issue ---------------------------------------------------------------------------------
async function overlaySettings(appId: string, override?: any) {
  const base = { ...settings.overlay_defaults };
  const o = override || {};
  const clamp = (v: any, lo: number, hi: number, d: number) => (Number.isFinite(+v) ? Math.min(hi, Math.max(lo, +v)) : d);
  return { scale: clamp(o.scale, 0.5, 1.3, base.scale), dx: clamp(o.dx, -40, 40, base.dx), dy: clamp(o.dy, -12, 12, base.dy), sig_ratio: clamp(o.sig_ratio, 0.5, 1.2, base.sig_ratio),
    sig_dx: clamp(o.sig_dx, -90, 60, base.sig_dx ?? 0), sig_dy: clamp(o.sig_dy, -30, 20, base.sig_dy ?? 0) };
}

export function contentHash(rendered: any, overlay: any, tplSha: string, assets: string) {
  return sha256(stableStringify({ rendered, overlay, tplSha, assets }));
}

export async function renderPreview(app: any, overlayIn?: any, approvedDateIL = israelDate()) {
  const data = await currentData(app);
  const rendered = buildRendered(data, { enOverrides: data._en_overrides, approvedDateIL });
  const overlay = await overlaySettings(app.id, overlayIn);
  const a = assetPaths();
  const dir = path.join(STORE, '_preview', app.id, String(app.current_revision));
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const out = path.join(dir, 'preview.pdf');
  const res = await runPython({ cmd: 'render', rendered, out, png_dir: path.join(dir, 'png'), dpi: 96, watermark: 'תצוגה מקדימה · PREVIEW · לא בתוקף', allow_errors: true,
    overlay: { stamp: a.stamp, signature: a.signature, ...overlay } });
  const hash = contentHash(rendered, overlay, MAP_SHA(), assetsHash());
  return { ...res, preview_hash: hash, overlay, rendered, data };
}
const MAP_SHA = () => MAPPING.template.sha256 as string;

export async function issueBlockers(app: any, data: any) {
  const pendingReconfirm = false; // declaration corrections are re-confirmed by the client inside the signing flow
  return readiness(app, data, { assetsReal: assetsAreReal(settings.signing_assets_sha256) || (!cfg.production && cfg.allowMock && settings.allow_demo_assets_in_staging === true),
    enOverrides: data._en_overrides, pendingReconfirm });
}

export async function issue(id: string, user: any, session: any, body: any, idemKey: string) {
  if (!user.can_issue || user.role !== 'issuer') throw new HttpError(403, 'not_authorised_to_issue');
  if (!session.mfa_ok) throw new HttpError(403, 'mfa_required');
  if (!idemKey || idemKey.length < 16) throw new HttpError(400, 'idempotency_key_required');
  const prior = await one('SELECT * FROM approvals WHERE idempotency_key=$1', [idemKey]);
  if (prior) return { approval_id: prior.id, duplicate: true };
  const app = await loadApp(id);
  if (app.version !== +body.version) throw new HttpError(409, 'version_conflict', { current_version: app.version });
  const data = await currentData(app);
  const blockers = await issueBlockers(app, data);
  // recompute the exact content the approver saw (preview hash)
  const approvedDateIL = israelDate();
  const pv = await renderPreview(app, body.overlay, approvedDateIL);
  const overflow = (pv.errors || []).filter((e: any) => e.code === 'FIELD_OVERFLOW');
  for (const e of overflow) blockers.push({ code: 'field_overflow', detail: `${e.target}: ${e.msg}` });
  if (blockers.length) throw new HttpError(422, 'not_ready', { blockers });
  if (pv.preview_hash !== body.preview_hash) throw new HttpError(409, 'preview_outdated', { preview_hash: pv.preview_hash });
  return tx(async (c) => {
    const locked = (await c.query('SELECT * FROM applications WHERE id=$1 FOR UPDATE', [id])).rows[0];
    if (locked.version !== app.version) throw new HttpError(409, 'version_conflict', { current_version: locked.version });
    const dup = (await c.query('SELECT id FROM approvals WHERE idempotency_key=$1', [idemKey])).rows[0];
    if (dup) return { approval_id: dup.id, duplicate: true };
    const active = (await c.query("SELECT id FROM approvals WHERE application_id=$1 AND status='active'", [id])).rows[0];
    if (active) throw new HttpError(409, 'already_issued');
    const snapshot = { data, rendered: pv.rendered, overlay: pv.overlay, approved_by: user.email, approved_at_utc: new Date().toISOString(), approved_date_il: approvedDateIL };
    const r = await c.query(`INSERT INTO approvals(application_id, revision, app_version, idempotency_key, preview_hash, data_hash, template_sha256, assets_hash, snapshot_enc, overlay, approved_by, approved_date_il)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING id`,
      [id, locked.current_revision, locked.version, idemKey, pv.preview_hash, dataHash(data), MAP_SHA(), assetsHash(), encrypt(snapshot), JSON.stringify(pv.overlay), user.id, approvedDateIL]);
    await c.query("UPDATE applications SET status='approved', updated_at=now() WHERE id=$1", [id]);
    await enqueue(c, { app: id, rev: locked.current_revision, job: 'render_and_issue', channel: 'provider', recipient: 'client', payload: { approval_id: r.rows[0].id } });
    await audit(c, id, user.id, 'approved_for_signature', { revision: locked.current_revision, preview_hash: pv.preview_hash, approved_date_il: approvedDateIL });
    return { approval_id: r.rows[0].id, duplicate: false };
  });
}

/** Cancel an issued version: verified provider cancellation, revoke links, stop open jobs. */
export async function revoke(id: string, user: any, session: any, reason: string) {
  if (user.role !== 'issuer' || !session.mfa_ok) throw new HttpError(403, 'not_authorised');
  const app = await loadApp(id);
  const approval = await one("SELECT * FROM approvals WHERE application_id=$1 AND status='active'", [id]);
  if (!approval) throw new HttpError(409, 'nothing_to_revoke');
  const env = await one('SELECT * FROM envelopes WHERE approval_id=$1', [approval.id]);
  if (env?.status === 'completed' || env?.status === 'verified') throw new HttpError(409, 'signature_completed_cannot_replace');
  if (env?.provider_envelope_id) {
    try { await signatureAdapter().revoke(env.provider_envelope_id); }
    catch (e: any) {
      if (/COMPLETED/i.test(e.message)) {
        await q("UPDATE applications SET manual_review='race_revoke_vs_complete', updated_at=now() WHERE id=$1", [id]);
        await audit({ query: q as any }, id, user.id, 'revoke_race_manual_review', { error: e.message });
        throw new HttpError(409, 'race_manual_review');
      }
      throw new HttpError(502, 'provider_cancel_failed', { error: e.message });
    }
  }
  await tx(async (c) => {
    await c.query("UPDATE approvals SET status='revoked' WHERE id=$1", [approval.id]);
    if (env) await c.query("UPDATE envelopes SET status='revoked', revoked_at=now() WHERE id=$1", [env.id]);
    await c.query('UPDATE secure_links SET revoked_at=now() WHERE application_id=$1 AND revoked_at IS NULL', [id]);
    await c.query("UPDATE outbox SET status='cancelled', updated_at=now() WHERE application_id=$1 AND status IN ('pending','running','unknown','blocked')", [id]);
    await c.query("UPDATE applications SET status='revoked', updated_at=now() WHERE id=$1", [id]);
    await audit(c, id, user.id, 'revoked', { reason, envelope: env?.id });
  });
  return { ok: true, status: 'revoked', previous_status: app.status };
}

// ---------------------------------------------------------------------------------------------
// Owner actions on a whole application: cancel (keeps everything, status "revoked" = בוטלה) and permanent delete.
const LIVE_ENV = ['creating', 'unknown', 'sent', 'partial'];
const isOwner = (user: any) => user.role === 'issuer' && !!user.can_issue;

/** Cancel a registration at any stage. A signing round still open at the provider is blocked there first. */
export async function cancelApplication(id: string, user: any, session: any, reason: string) {
  if (!isOwner(user)) throw new HttpError(403, 'owner_only');
  if (String(reason || '').trim().length < 3) throw new HttpError(422, 'reason_required');
  const app = await loadApp(id);
  if (app.status === 'revoked') throw new HttpError(409, 'already_cancelled');
  const active = await one("SELECT a.id, e.status AS env_status FROM approvals a LEFT JOIN envelopes e ON e.approval_id=a.id WHERE a.application_id=$1 AND a.status='active'", [id]);
  if (active && (!active.env_status || LIVE_ENV.includes(active.env_status))) await revoke(id, user, session, reason);   // blocks the PowerDoc link
  await tx(async (c) => {
    await c.query('UPDATE secure_links SET revoked_at=now() WHERE application_id=$1 AND revoked_at IS NULL', [id]);
    await c.query("UPDATE outbox SET status='cancelled', updated_at=now() WHERE application_id=$1 AND status IN ('pending','running','unknown','blocked','failed')", [id]);
    await c.query("UPDATE applications SET status='revoked', updated_at=now() WHERE id=$1", [id]);
    await audit(c, id, user.id, 'application_cancelled', { reason: String(reason).trim(), previous_status: app.status });
  });
  return { ok: true, status: 'revoked', previous_status: app.status };
}

/** Delete an application and everything stored for it (data, documents, files, log). Irreversible. */
export async function purgeApplication(id: string, user: any, reason: string, confirm: string) {
  if (!isOwner(user)) throw new HttpError(403, 'owner_only');
  if (String(reason || '').trim().length < 3) throw new HttpError(422, 'reason_required');
  const app = await loadApp(id);
  const ref = id.slice(0, 8).toUpperCase();
  if (String(confirm || '').trim().toUpperCase() !== ref) throw new HttpError(422, 'confirm_mismatch');
  // a link the client could still sign must be closed at the provider first; if that fails nothing is deleted
  for (const env of await q('SELECT * FROM envelopes WHERE application_id=$1', [id])) {
    // an envelope of another provider (old demo rounds) has nothing open at the current provider
    if (!env.provider_envelope_id || !LIVE_ENV.includes(env.status) || env.provider !== signatureAdapter().name) continue;
    try { await signatureAdapter().revoke(env.provider_envelope_id); }
    catch (e: any) { throw new HttpError(502, 'provider_cancel_failed', { error: String(e.message || e).slice(0, 200) }); }
  }
  await tx(async (c) => {
    await c.query('INSERT INTO purge_allow(application_id) VALUES ($1) ON CONFLICT (application_id) DO NOTHING', [id]);
    const envSub = 'SELECT id FROM envelopes WHERE application_id=$1';
    await c.query(`DELETE FROM page_actions WHERE envelope_id IN (${envSub})`, [id]);
    await c.query(`DELETE FROM webhook_events WHERE envelope_id IN (${envSub})`, [id]);
    for (const t of ['secure_links', 'outbox', 'documents', 'drafts']) await c.query(`DELETE FROM ${t} WHERE application_id=$1`, [id]);
    for (const t of ['envelopes', 'approvals', 'revisions', 'audit_events']) await c.query(`DELETE FROM ${t} WHERE application_id=$1`, [id]);
    await c.query('DELETE FROM applications WHERE id=$1', [id]);
    await c.query('DELETE FROM purge_allow WHERE application_id=$1', [id]);
    // what remains: who deleted which reference and why (no personal data)
    await audit(c, null, user.id, 'application_deleted', { ref, reason: String(reason).trim(), previous_status: app.status });
  });
  for (const dir of [path.join(STORE, id), path.join(STORE, '_preview', id)]) fs.rmSync(dir, { recursive: true, force: true });
  return { ok: true, deleted: ref };
}
