// Signature provider adapters.
//  * PowerDocAdapter: built ONLY from the documented routes at docs.powerdoc.co.il
//      POST /api/v1/submission/onetime/send      (create submission from PDF, "EOT")
//      PUT  /api/v1/submission/block/{id}          (cancel)
//      GET  /api/v1/submission/post/document/{documentToken}   (signed file, token from signedWithToken event)
//      POST /api/v1/event  /  GET /api/v1/event/list            (callback listeners)
//      GET  /api/v1/common/forms , GET /api/v1/submission/{signedFormId}   (template structure)
//    Auth header: "Authorization: Bearer {APIKey};{AccountToken}"
//  * MockProvider: in-process staging provider (see mockProvider.ts). Never enabled in production.
import { cfg, settings } from '../config.ts';
import { safeEqual } from '../lib/crypto.ts';

export type Anchor = { name: string; key: string; page: number; lang: string; rect: number[]; type: 'Signature' | 'Date'; pw?: number; ph?: number };

/** PowerDoc area position = percent of the rendered page, origin top-left (observed in GET /api/v1/submission/{id}:
 *  e.g. width 17.15, top 60.33). PDF rects from PyMuPDF are points with origin top-left, so: value / page size * 100. */
export function percentPosition(a: Anchor) {
  const pw = a.pw || 594.96, ph = a.ph || 841.92;
  const [x0, y0, x1, y1] = a.rect;
  const r = (v: number) => Math.round(v * 10000) / 10000;
  return { width: r(((x1 - x0) / pw) * 100), height: r(((y1 - y0) / ph) * 100), top: r((y0 / ph) * 100), left: r((x0 / pw) * 100) };
}
export type CreateReq = {
  envelopeId: string; revision: number; pdf: Buffer; anchors: Anchor[];
  client: { name: string; email: string; phone: string; lang: 'he' | 'en' };
  callbackUrl: string; returnUrl: string; externalRef: string;
};
export type ProviderEvent = {
  eventId: string; type: 'signed' | 'opened' | 'submitted' | 'blocked' | 'declined' | 'expired' | 'failed' | 'other';
  providerEnvelopeId: string; ref: string; revision: string; createdAt: Date;
  signedAreas: { page: number; type: string; hasValue: boolean }[]; audit: any[]; documentToken?: string; signedDate?: string; signerEmail?: string; signerPhone?: string;
};
export type VerifiedState = { status: string; signedPages: number[]; signerEmail?: string; signerPhone?: string; evidence?: any; signedDate?: string };

export interface SignatureAdapter {
  name: string; live: boolean;
  /** true when the provider itself delivers the signing invitation to the client (PowerDoc send_mode=provider) */
  readonly sendsInvite: boolean;
  capabilities: Record<string, 'verified' | 'documented' | 'unverified' | 'unsupported'>;
  createEnvelope(r: CreateReq): Promise<{ providerEnvelopeId: string; signingLink: string }>;
  revoke(providerEnvelopeId: string): Promise<void>;
  parseCallback(headers: Record<string, any>, raw: Buffer): ProviderEvent; // throws on invalid signature
  verify(ev: ProviderEvent, anchors?: Anchor[]): Promise<VerifiedState>; // re-check with the provider API
  fetchSigned(ev: ProviderEvent): Promise<{ pdf: Buffer; evidence: Buffer | null }>;
  status(providerEnvelopeId: string): Promise<VerifiedState | null>;   // reconciliation (null = unsupported)
}

export class ProviderUnknownResult extends Error {}

/** The live API answers the signed-document route with JSON: a string holding the PDF in base64
 *  ("JVBERi0..."). Accept that, an object wrapping such a string, or a raw PDF body. */
export function decodeSignedDocument(raw: Buffer, contentType: string): Buffer {
  if (raw.subarray(0, 5).toString('latin1') === '%PDF-') return raw;
  let j: any;
  try { j = JSON.parse(raw.toString('utf8')); } catch { throw new Error('POWERDOC_DOWNLOAD_UNREADABLE:' + contentType.slice(0, 40)); }
  const str = typeof j === 'string' ? j : j && typeof j === 'object' ? Object.values(j).find((v) => typeof v === 'string' && /^JVBER/.test(v)) : undefined;
  if (typeof str !== 'string') throw new Error('POWERDOC_DOWNLOAD_NO_DOCUMENT');
  return Buffer.from(str.replace(/^data:application\/pdf;base64,/, ''), 'base64');
}


/** Recursively lower-case the first letter of every object key (PascalCase -> camelCase). */
export function camelKeys(v: any): any {
  if (Array.isArray(v)) return v.map(camelKeys);
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k.charAt(0).toLowerCase() + k.slice(1), camelKeys(x)]));
  return v;
}
/** PowerDoc timestamps carry no offset and are Israel local time ("2026-12-14T09:09:17.743"). Explicit offsets are kept. */
export function israelLocalToDate(s: string): Date {
  const t = s.trim().replace(' ', 'T');
  if (!t) return new Date(NaN);
  if (/[zZ]$|[+-]\d\d:?\d\d$/.test(t)) return new Date(t);
  const asUtc = new Date(t + 'Z');
  // offset of Asia/Jerusalem at that moment (+02:00 winter, +03:00 summer)
  const fmt = new Intl.DateTimeFormat('en-US', { timeZone: 'Asia/Jerusalem', hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' });
  const parts = Object.fromEntries(fmt.formatToParts(asUtc).map((p) => [p.type, p.value]));
  const local = Date.UTC(+parts.year, +parts.month - 1, +parts.day, +parts.hour, +parts.minute, +parts.second);
  const offset = local - Math.floor(asUtc.getTime() / 1000) * 1000;
  return new Date(asUtc.getTime() - offset);
}


/** Label shown to the signer above each area (never the technical anchor name). */
export function areaLabel(a: Anchor, lang: string) {
  if (a.type === 'Date') return lang === 'he' ? `תאריך חתימה · עמוד ${a.page}` : `Signing date · page ${a.page}`;
  return lang === 'he' ? `חתימת המשקיע · עמוד ${a.page} מתוך 14` : `Investor signature · page ${a.page} of 14`;
}

// ---------------------------------------------------------------------------------------------
/** Israeli mobile (+9725XXXXXXXX or 05XXXXXXXX): the only numbers PowerDoc SMS is used for. */
export const isIsraeliMobile = (phone?: string) => /^(\+972|0)5\d{8}$/.test(String(phone || '').replace(/[\s-]/g, ''));
/** The PowerDoc channel for this client: "Phone" (SMS) when SMS is chosen and the number is an Israeli mobile, else "Email". */
export function providerTarget(phone?: string): 'Phone' | 'Email' {
  const t = settings.signature.powerdoc?.provider_target;
  return (t === 'Phone' || t === 'PhoneAndEmail') && isIsraeliMobile(phone) ? 'Phone' : 'Email';
}

export class PowerDocAdapter implements SignatureAdapter {
  name = 'powerdoc'; live = true;
  // send_mode "provider": PowerDoc sends the signing link to the client itself (target Email or Phone=SMS, allowSend=true).
  // PowerDoc's documented targets are Phone (SMS), Email and Link only; WhatsApp is not a PowerDoc channel,
  // so a WhatsApp invite always goes through our own WhatsApp adapter.
  get sendsInvite() { return (settings.signature.powerdoc?.send_mode || 'link') === 'provider'; }
  capabilities = {
    create_external_envelope: 'documented',            // /submission/onetime/send
    link_under_our_control: 'documented',              // allowSend=false + target "Link" returns the link
    fourteen_page_actions: 'documented',               // 14 Signature areas, must=true, one per page
    no_auto_copy_signature: 'documented',              // copySignDescription not sent -> CopySign disabled
    system_signed_dates: 'unverified',                 // not needed in signed_date_mode=send_date (date drawn into the PDF)                 // Date area auto-fill with completion date not documented
    progress_counter_0_14: 'unverified',               // provider UI counter not documented
    cancel: 'documented',                              // PUT /submission/block/{id}
    callback_authentication: 'documented',             // static "token" header only (no HMAC) -> compensated, see webhooks
    status_query_for_reconcile: 'unsupported',         // no "get submission status" route documented
    signed_original: 'documented',                     // signedWithToken + GET /submission/post/document/{token}
    evidence_log: 'documented',                        // audit trail appended to signed PDF + callbackAuditType=All
    suppress_provider_messages: 'documented',          // allowSend=false, emailNotification=None
  } as const;

  private headers() {
    if (!cfg.powerdoc.apiKey || !cfg.powerdoc.accountToken) throw new Error('BLOCKED: POWERDOC_API_KEY/POWERDOC_ACCOUNT_TOKEN missing');
    return { 'Content-Type': 'application/json', Authorization: `Bearer ${cfg.powerdoc.apiKey};${cfg.powerdoc.accountToken}` };
  }
  private url(route: string) { return settings.signature.powerdoc.base_url.replace(/\/$/, '') + route; }

  async call(method: string, route: string, body?: any) {
    let r: Response;
    try {
      r = await fetch(this.url(route), { method, headers: this.headers(), body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(60000) });
    } catch (e: any) {
      // network timeout after sending: the result is unknown -> caller must check before retrying
      throw new ProviderUnknownResult('POWERDOC_NETWORK:' + e.message);
    }
    const text = await r.text();
    let j: any; try { j = JSON.parse(text); } catch { j = { raw: text.slice(0, 200) }; }
    if (!r.ok || (j && j.error && j.error !== 0)) {
      if (r.status >= 500) throw new ProviderUnknownResult(`POWERDOC_${r.status}:${j?.errorCode || ''}`);
      throw new Error(`POWERDOC_${r.status}:${j?.errorCode || j?.error || ''}:${j?.message || j?.errorMessage || ''}`);
    }
    return j;
  }

  /** Positions: if area_template_id is set, copy them from that template (displayName = anchor name).
   *  Otherwise compute them from the PDF anchors in PowerDoc's percent units (see percentPosition). */
  async areaPositions(anchors: Anchor[] = []): Promise<Record<string, any>> {
    const tid = settings.signature.powerdoc.area_template_id;
    if (!tid) {
      const out: Record<string, any> = {};
      for (const a of anchors) out[a.name] = { position: percentPosition(a), type: a.type };
      return out;
    }
    const s = await this.call('GET', `/api/v1/submission/${encodeURIComponent(tid)}`);
    const out: Record<string, any> = {};
    for (const p of s.pages || []) for (const a of p.areas || []) if (a.displayName) out[a.displayName] = { pageId: p.id, position: a.position, type: a.type };
    return out;
  }

  async createEnvelope(r: CreateReq) {
    const pos = await this.areaPositions(r.anchors);
    const pages: any[] = [];
    let areaId = 10000;
    for (const a of r.anchors) {
      const p = pos[a.name];
      if (!p) throw new Error(`BLOCKED: template has no area named ${a.name}`);
      let page = pages.find((x) => x.id === a.page - 1);
      if (!page) { page = { id: a.page - 1, areas: [] }; pages.push(page); }
      page.areas.push({
        // displayName is what the signer sees above the box; positions are matched by a.name, not by this label
        id: areaId++, displayName: areaLabel(a, r.client.lang), value: null, type: a.type, must: true, forAccountOnly: false,
        description: '', // a description opens an extra "אישור" step on every page; the label already says "page N of 14"
        position: p.position, priority: a.page,
      });
    }
    const submission = {
      signedFormId: settings.signature.powerdoc.eot_signed_form_id || undefined,
      callbackId: r.envelopeId, callbackAddId: String(r.revision), callbackLink: r.callbackUrl,
      callbackDataType: 'Signature,Date', callbackAuditType: 'All',
      // no externalID: PowerDoc appends it to the client's name in the invitation ("דנה לוי9c0891bb"); callbackId identifies the envelope
      clientName: r.client.name,
      phone: r.client.phone.replace(/^\+972/, '0'), email: r.client.email,
      ...this.delivery(r.client.phone), language: r.client.lang,
      redirectLink: r.returnUrl, isSaveDisplay: true, isActive: true, pages,
    };
    const j = await this.call('POST', '/api/v1/submission/onetime/send', { submission, extension: 'PDF', contentBase64: r.pdf.toString('base64') });
    if (!j.submissionId || !j.result) throw new ProviderUnknownResult('POWERDOC_NO_SUBMISSION_ID');
    return { providerEnvelopeId: j.submissionId, signingLink: j.result };
  }

  /** Who delivers the invitation. "provider": PowerDoc emails or texts the client; "link": we get the link and send it ourselves.
   *  provider_target: Email | Phone (SMS) | PhoneAndEmail (PowerDoc SMS + our own branded email). PowerDoc SMS is used only for
   *  an Israeli mobile number; any other number falls back to PowerDoc email. */
  delivery(phone?: string) {
    const pd = settings.signature.powerdoc || {};
    if (!this.sendsInvite) return { target: 'Link', allowSend: false, emailNotification: 'None' };
    const target = providerTarget(phone);
    const note = ['None', 'WithoutSignedFile', 'WithSignedFile'].includes(pd.email_notification) ? pd.email_notification : 'None';
    return { target, allowSend: true, emailNotification: note };
  }

  async revoke(id: string) { await this.call('PUT', `/api/v1/submission/block/${encodeURIComponent(id)}`, {}); }

  parseCallback(headers: Record<string, any>, raw: Buffer): ProviderEvent {
    const tok = String(headers['token'] || '');
    if (!cfg.powerdoc.callbackToken || !safeEqual(tok, cfg.powerdoc.callbackToken)) throw new Error('bad_callback_token');
    // Live payloads use PascalCase keys (Event, SubmissionId, CustomerRequestId, Data[].ElementType ...) while the
    // docs show camelCase: normalise every key to camelCase so both shapes parse the same way.
    const b = camelKeys(JSON.parse(raw.toString('utf8')));
    const ev = String(b.event || '').toLowerCase();
    const type = ev.startsWith('signed') ? 'signed' : ev === 'blocked' ? 'blocked' : ev === 'opened' || ev === 'reopened' ? 'opened' : ev === 'submit' ? 'submitted' : 'other';
    const audits = Array.isArray(b.audit) ? b.audit : b.audit ? [b.audit] : [];
    return {
      eventId: `pd:${b.submissionId}:${b.event}:${b.created}:${audits.map((a: any) => a.id).join(',')}`,
      type: type as any, providerEnvelopeId: b.submissionId, ref: b.customerRequestId || b.callbackId, revision: b.customerRequestAddId ?? b.callbackAddId ?? '', createdAt: israelLocalToDate(String(b.created || '')),
      signedAreas: (b.data || []).map((d: any) => ({ page: -1, type: d.elementType, hasValue: !!d.value, id: d.id })),
      audit: audits, documentToken: b.documentList?.[0]?.documentToken, signerEmail: b.email, signerPhone: b.phone,
    };
  }

  async verify(ev: ProviderEvent, anchors: Anchor[] = []): Promise<VerifiedState> {
    // No status route is documented. Verification = authenticated download succeeds (fetchSigned) +
    // 14 Signature areas carry values + audit shows Sign actions on all 14 pages.
    // Page of a Sign action: from its AreaId (createEnvelope numbers areas 10000+i in anchor order), else from
    // PageId, which the live audit reports 1-based (area 10000 on the first page -> PageId 1).
    const pageOf = (a: any) => {
      const area = Number(a.areaId ?? a.AreaId);
      if (anchors.length && Number.isInteger(area) && anchors[area - 10000]) return anchors[area - 10000].page;
      const pid = a.pageId ?? a.PageId;
      return pid === undefined || pid === null ? null : Number(pid);
    };
    const pages = [...new Set(ev.audit.filter((a: any) => /^sign$/i.test(String(a.action))).map(pageOf).filter((x: any) => x !== null && x >= 1 && x <= 14))].sort((a: any, b: any) => a - b) as number[];
    const signedAreas = ev.signedAreas.filter((a) => /signature/i.test(a.type) && a.hasValue).length;
    return { status: ev.type === 'signed' && signedAreas >= 14 ? 'completed' : ev.type, signedPages: pages, signerEmail: ev.signerEmail, signerPhone: ev.signerPhone, evidence: { audit: ev.audit, signedAreas } };
  }

  async fetchSigned(ev: ProviderEvent) {
    if (!ev.documentToken) throw new Error('POWERDOC_NO_DOCUMENT_TOKEN');
    const r = await fetch(this.url(`/api/v1/submission/post/document/${encodeURIComponent(ev.documentToken)}`), { headers: this.headers(), signal: AbortSignal.timeout(120000) });
    const raw = Buffer.from(await r.arrayBuffer());
    if (!r.ok) {
      let code = ''; try { code = String(JSON.parse(raw.toString('utf8')).errorCode || ''); } catch { /* not json */ }
      // the documentToken lives 30 minutes; after that only a rePOST from the PowerDoc UI (Reports) issues a new one
      if (code === '4099007') throw new Error('POWERDOC_DOCUMENT_TOKEN_EXPIRED: repost the signed event from PowerDoc (Reports > history > Repost)');
      throw new Error('POWERDOC_DOWNLOAD_' + r.status + (code ? ':' + code : ''));
    }
    const pdf = decodeSignedDocument(raw, r.headers.get('content-type') || '');
    return { pdf, evidence: Buffer.from(JSON.stringify({ audit: ev.audit, source: 'powerdoc-callback' }, null, 1)) };
  }

  async status() { return null; }

  /** Read-only connectivity check (does not consume sends). */
  async check() { return this.call('GET', '/api/v1/common/forms'); }
}
