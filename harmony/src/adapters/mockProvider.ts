// MOCK signature provider — staging only (ALLOW_MOCK_PROVIDER=1). It imitates the contract our
// system needs (envelope, 14 page actions, completion date, callback, signed original, evidence),
// so the whole lifecycle can be tested without a live provider. It makes NO legal or
// cryptographic claim and is clearly labelled as MOCK in the UI and in the PDF metadata.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { PRIVATE_DIR, cfg } from '../config.ts';
import { hmac, randomToken, safeEqual, sha256 } from '../lib/crypto.ts';
import { israelDate, signedDateIsSendDate } from '../lib/mapping.ts';
import { assetPaths, runPython } from '../lib/storage.ts';
import type { SignatureAdapter, CreateReq, ProviderEvent } from './signature.ts';

const DIR = path.join(PRIVATE_DIR, 'mock-provider');
fs.mkdirSync(DIR, { recursive: true, mode: 0o700 });
const MOCK_SECRET = () => hmac('mock-provider-callback-secret');

type Env = {
  id: string; ref: string; revision: number; status: string; anchors: any[]; client: any; callbackUrl: string; returnUrl: string;
  actions: { page: number; at: string }[]; events: any[]; signedDate?: string; completedAt?: string; linkToken: string; createdAt: string; notice?: any;
};
const file = (id: string) => path.join(DIR, id.replace(/[^a-zA-Z0-9-]/g, '') + '.json');
export const load = (id: string): Env | null => (fs.existsSync(file(id)) ? JSON.parse(fs.readFileSync(file(id), 'utf8')) : null);
const save = (e: Env) => { const f = file(e.id); fs.writeFileSync(f + '.tmp', JSON.stringify(e, null, 1), { mode: 0o600 }); fs.renameSync(f + '.tmp', f); };
// The host may run several Node processes behind LiteSpeed: page actions arriving in parallel must not overwrite each
// other. Every change re-reads the envelope under a cross-process lock (atomic mkdir), applies the change and saves.
const nap = (ms: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
function mutate(id: string, fn: (e: Env) => void): Env {
  const lock = file(id) + '.lock'; const until = Date.now() + 5000;
  for (;;) {
    try { fs.mkdirSync(lock); break; } catch (x: any) {
      if (x.code !== 'EEXIST') throw x;
      try { if (Date.now() - fs.statSync(lock).mtimeMs > 15000) { fs.rmdirSync(lock); continue; } } catch { continue; }
      if (Date.now() > until) throw new Error('busy');
      nap(5);
    }
  }
  try { const e = load(id); if (!e) throw new Error('not_found'); fn(e); save(e); return e; }
  finally { fs.rmdirSync(lock); }
}
export function findByLink(token: string): Env | null {
  for (const f of fs.readdirSync(DIR)) if (f.endsWith('.json')) {
    const e = JSON.parse(fs.readFileSync(path.join(DIR, f), 'utf8'));
    if (e.linkToken && safeEqual(e.linkToken, token)) return e;
  }
  return null;
}

export const mockTestHooks = { dropNextCallback: false, failNextDownload: 0, partialNextDownload: false };

async function emit(e: Env, event: string, extra: any = {}) {
  const body = { event, envelope: e.id, ref: e.ref, revision: e.revision, created: new Date().toISOString(),
    event_id: `mock-${e.id}-${event}-${e.events.length}`, actions: e.actions.map((a) => a.page), ...extra };
  e.events.push(body); mutate(e.id, (x) => { x.events.push(body); });
  if (mockTestHooks.dropNextCallback) { mockTestHooks.dropNextCallback = false; return body; } // simulate a lost webhook
  const raw = JSON.stringify(body);
  const t = Math.floor(Date.now() / 1000);
  const sig = crypto.createHmac('sha256', MOCK_SECRET()).update(`${t}.${raw}`).digest('hex');
  await fetch(e.callbackUrl, { method: 'POST', headers: { 'content-type': 'application/json', 'x-mock-signature': `t=${t},v1=${sig}` }, body: raw }).catch(() => {});
  return body;
}

export class MockSignatureAdapter implements SignatureAdapter {
  name = 'mock'; live = false; readonly sendsInvite = false;
  capabilities = Object.fromEntries(['create_external_envelope', 'link_under_our_control', 'fourteen_page_actions', 'no_auto_copy_signature',
    'system_signed_dates', 'progress_counter_0_14', 'cancel', 'callback_authentication', 'status_query_for_reconcile', 'signed_original',
    'evidence_log', 'suppress_provider_messages'].map((k) => [k, 'verified'])) as any;

  async createEnvelope(r: CreateReq) {
    const id = 'mockenv-' + crypto.randomUUID();
    fs.writeFileSync(path.join(DIR, id + '.issued.pdf'), r.pdf, { mode: 0o600 });
    const pngDir = path.join(DIR, id + '-pages');
    const pm = await import('node:child_process');
    pm.execFileSync(cfg.python, ['-I', '-c', `import pymupdf,sys,os\nd=pymupdf.open(sys.argv[1]);os.makedirs(sys.argv[2],exist_ok=True)\nfor p in d: p.get_pixmap(dpi=72).save(os.path.join(sys.argv[2],f"{p.number+1}.png"))`, path.join(DIR, id + '.issued.pdf'), pngDir]);
    const e: Env = { id, ref: r.envelopeId, revision: r.revision, status: 'sent', anchors: r.anchors, client: r.client, callbackUrl: r.callbackUrl, returnUrl: r.returnUrl,
      actions: [], events: [], linkToken: randomToken(24), createdAt: new Date().toISOString() };
    save(e);
    return { providerEnvelopeId: id, signingLink: `${cfg.publicBase}/harmony-api/mock-provider/s/${e.linkToken}` };
  }

  async revoke(id: string) {
    const e = load(id); if (!e) throw new Error('MOCK_NOT_FOUND');
    if (e.status === 'completed') throw new Error('MOCK_ALREADY_COMPLETED');
    e.status = 'revoked'; e.linkToken = ''; save(e);
  }

  parseCallback(headers: Record<string, any>, raw: Buffer): ProviderEvent {
    const h = String(headers['x-mock-signature'] || '');
    const m = /^t=(\d+),v1=([a-f0-9]{64})$/.exec(h);
    if (!m) throw new Error('bad_signature_header');
    const t = +m[1];
    if (Math.abs(Date.now() / 1000 - t) > 300) throw new Error('stale_callback');           // time limit
    const expect = crypto.createHmac('sha256', MOCK_SECRET()).update(`${t}.${raw.toString('utf8')}`).digest('hex');
    if (!safeEqual(expect, m[2])) throw new Error('bad_signature');
    const b = JSON.parse(raw.toString('utf8'));
    const type = ({ completed: 'signed', declined: 'declined', expired: 'expired', revoked: 'blocked', opened: 'opened', page_signed: 'other' } as any)[b.event] || 'other';
    return { eventId: b.event_id, type, providerEnvelopeId: b.envelope, ref: b.ref, revision: String(b.revision), createdAt: new Date(b.created),
      signedAreas: (b.actions || []).map((p: number) => ({ page: p, type: 'Signature', hasValue: true })), audit: [], signedDate: b.signed_date };
  }

  async verify(ev: ProviderEvent, _anchors?: unknown) { return this.statusOf(ev.providerEnvelopeId); }
  private statusOf(id: string) {
    const e = load(id); if (!e) throw new Error('MOCK_NOT_FOUND');
    return { status: e.status, signedPages: [...new Set(e.actions.map((a) => a.page))].sort((a, b) => a - b), signerEmail: e.client.email, signerPhone: e.client.phone,
      signedDate: e.signedDate, evidence: { actions: e.actions, events: e.events.map((x) => ({ event: x.event, created: x.created })), completedAt: e.completedAt } };
  }
  async status(id: string) { return this.statusOf(id); }

  async fetchSigned(ev: ProviderEvent) {
    if (mockTestHooks.failNextDownload > 0) { mockTestHooks.failNextDownload--; throw new Error('MOCK_DOWNLOAD_FAILED'); }
    const p = path.join(DIR, ev.providerEnvelopeId + '.signed.pdf');
    let pdf = fs.readFileSync(p);
    if (mockTestHooks.partialNextDownload) { mockTestHooks.partialNextDownload = false; pdf = pdf.subarray(0, Math.floor(pdf.length / 2)); }
    const e = load(ev.providerEnvelopeId)!;
    const evidence = Buffer.from(JSON.stringify({ provider: 'MOCK', envelope: e.id, ref: e.ref, revision: e.revision, signer: { email: e.client.email, phone: e.client.phone },
      page_actions: e.actions, signed_date: e.signedDate, completed_at: e.completedAt, sealed_sha256: sha256(fs.readFileSync(p)), note: 'MOCK evidence — not a legal audit trail' }, null, 1));
    return { pdf, evidence };
  }
}

// ---- mock signing session actions (called from routes) ----------------------------------------
export async function mockSignPage(e0: Env, page: number) {
  if (!(page >= 1 && page <= 14)) throw new Error('bad_page');
  const e = mutate(e0.id, (e) => {
    if (e.status !== 'sent' && e.status !== 'partial') throw new Error('not_open');
    if (!e.actions.some((a) => a.page === page)) e.actions.push({ page, at: new Date().toISOString() });
    e.status = 'partial';
  });
  await emit(e, 'page_signed', { page });
  return e.actions.length;
}
export async function mockComplete(e0: Env, finalConfirmation: boolean, now = new Date()) {
  if (!finalConfirmation) throw new Error('final_confirmation_required');
  const e = load(e0.id) || e0;   // fresh copy: includes page actions written by other processes
  const pages = new Set(e.actions.map((a) => a.page));
  if (pages.size !== 14) throw new Error(`missing_pages:${[...Array(14).keys()].map((i) => i + 1).filter((p) => !pages.has(p)).join(',')}`);
  if (e.status === 'completed') return e;
  // signed_date = completion moment in Asia/Jerusalem, written INSIDE the provider flow before sealing
  e.signedDate = israelDate(now);
  e.completedAt = now.toISOString();
  const res = await runPython({ cmd: 'mock_sign', in: path.join(DIR, e.id + '.issued.pdf'), anchors: e.anchors, signature_image: assetPaths().mockInvestor,
    signed_date: signedDateIsSendDate() ? '' : e.signedDate, envelope_id: e.id, out: path.join(DIR, e.id + '.signed.pdf') });
  if (!res.ok) throw new Error('seal_failed');
  mutate(e.id, (x) => { x.status = 'completed'; x.linkToken = ''; x.signedDate = e.signedDate; x.completedAt = e.completedAt; });
  e.status = 'completed'; e.linkToken = '';
  await emit(e, 'completed', { signed_date: e.signedDate });
  return e;
}
export async function mockDecline(e: Env) { mutate(e.id, (x) => { x.status = 'declined'; x.linkToken = ''; }); e.status = 'declined'; e.linkToken = ''; await emit(e, 'declined'); }
export const pagePng = (e: Env, n: number) => path.join(DIR, e.id + '-pages', `${n}.png`);
