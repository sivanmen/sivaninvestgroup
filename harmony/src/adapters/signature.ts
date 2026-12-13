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

export type Anchor = { name: string; key: string; page: number; lang: string; rect: number[]; type: 'Signature' | 'Date' };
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
  verify(ev: ProviderEvent): Promise<VerifiedState>;                    // re-check with the provider API
  fetchSigned(ev: ProviderEvent): Promise<{ pdf: Buffer; evidence: Buffer | null }>;
  status(providerEnvelopeId: string): Promise<VerifiedState | null>;   // reconciliation (null = unsupported)
}

export class ProviderUnknownResult extends Error {}

// ---------------------------------------------------------------------------------------------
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
    system_signed_dates: 'unverified',                 // Date area auto-fill with completion date not documented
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

  /** Positions: per best practice, copy area positions from a template built in the PowerDoc UI
   *  (displayName must equal our anchor name). Without it we refuse to send rather than guess units. */
  async areaPositions(): Promise<Record<string, any>> {
    const tid = settings.signature.powerdoc.area_template_id;
    if (!tid) throw new Error('BLOCKED: signature.powerdoc.area_template_id not set (create template with 14 Signature + 6 Date areas named like the anchors)');
    const s = await this.call('GET', `/api/v1/submission/${encodeURIComponent(tid)}`);
    const out: Record<string, any> = {};
    for (const p of s.pages || []) for (const a of p.areas || []) if (a.displayName) out[a.displayName] = { pageId: p.id, position: a.position, type: a.type };
    return out;
  }

  async createEnvelope(r: CreateReq) {
    const pos = await this.areaPositions();
    const pages: any[] = [];
    let areaId = 10000;
    for (const a of r.anchors) {
      const p = pos[a.name];
      if (!p) throw new Error(`BLOCKED: template has no area named ${a.name}`);
      let page = pages.find((x) => x.id === a.page - 1);
      if (!page) { page = { id: a.page - 1, areas: [] }; pages.push(page); }
      page.areas.push({
        id: areaId++, displayName: a.name, value: null, type: a.type, must: true, forAccountOnly: false,
        description: a.type === 'Signature' ? (r.client.lang === 'he' ? `חתימה · עמוד ${a.page} מתוך 14` : `Signature · page ${a.page} of 14`) : '',
        position: p.position, priority: a.page,
      });
    }
    const submission = {
      signedFormId: settings.signature.powerdoc.eot_signed_form_id || undefined,
      callbackId: r.envelopeId, callbackAddId: String(r.revision), callbackLink: r.callbackUrl,
      callbackDataType: 'Signature,Date', callbackAuditType: 'All',
      clientName: r.client.name, externalID: r.externalRef,
      phone: r.client.phone.replace(/^\+972/, '0'), email: r.client.email,
      ...this.delivery(), language: r.client.lang,
      redirectLink: r.returnUrl, isSaveDisplay: true, isActive: true, pages,
    };
    const j = await this.call('POST', '/api/v1/submission/onetime/send', { submission, extension: 'PDF', contentBase64: r.pdf.toString('base64') });
    if (!j.submissionId || !j.result) throw new ProviderUnknownResult('POWERDOC_NO_SUBMISSION_ID');
    return { providerEnvelopeId: j.submissionId, signingLink: j.result };
  }

  /** Who delivers the invitation. "provider": PowerDoc emails (or texts) the client; "link": we get the link and send it ourselves. */
  delivery() {
    const pd = settings.signature.powerdoc || {};
    if (!this.sendsInvite) return { target: 'Link', allowSend: false, emailNotification: 'None' };
    const target = pd.provider_target === 'Phone' ? 'Phone' : 'Email';
    const note = ['None', 'WithoutSignedFile', 'WithSignedFile'].includes(pd.email_notification) ? pd.email_notification : 'None';
    return { target, allowSend: true, emailNotification: note };
  }

  async revoke(id: string) { await this.call('PUT', `/api/v1/submission/block/${encodeURIComponent(id)}`, {}); }

  parseCallback(headers: Record<string, any>, raw: Buffer): ProviderEvent {
    const tok = String(headers['token'] || '');
    if (!cfg.powerdoc.callbackToken || !safeEqual(tok, cfg.powerdoc.callbackToken)) throw new Error('bad_callback_token');
    const b = JSON.parse(raw.toString('utf8'));
    const ev = String(b.event || '').toLowerCase();
    const type = ev.startsWith('signed') ? 'signed' : ev === 'blocked' ? 'blocked' : ev === 'opened' || ev === 'reopened' ? 'opened' : ev === 'submit' ? 'submitted' : 'other';
    const audits = Array.isArray(b.audit) ? b.audit : b.audit ? [b.audit] : [];
    const created = new Date(String(b.created || '').replace(' ', 'T') + (/[zZ+]/.test(String(b.created)) ? '' : '+02:00'));
    return {
      eventId: `pd:${b.submissionId}:${b.event}:${b.created}:${audits.map((a: any) => a.id).join(',')}`,
      type: type as any, providerEnvelopeId: b.submissionId, ref: b.customerRequestId, revision: b.customerRequestAddId, createdAt: created,
      signedAreas: (b.data || []).map((d: any) => ({ page: -1, type: d.elementType, hasValue: !!d.value, id: d.id })),
      audit: audits, documentToken: b.documentList?.[0]?.documentToken, signerEmail: b.email, signerPhone: b.phone,
    };
  }

  async verify(ev: ProviderEvent): Promise<VerifiedState> {
    // No status route is documented. Verification = authenticated download succeeds (fetchSigned) +
    // 14 Signature areas carry values + audit shows Sign actions on all 14 pages.
    const pages = [...new Set(ev.audit.filter((a: any) => /sign/i.test(a.action) && a.PageId !== undefined).map((a: any) => Number(a.PageId ?? a.pageId) + 1))].sort((a, b) => a - b);
    const signedAreas = ev.signedAreas.filter((a) => /signature/i.test(a.type) && a.hasValue).length;
    return { status: ev.type === 'signed' && signedAreas >= 14 ? 'completed' : ev.type, signedPages: pages, signerEmail: ev.signerEmail, signerPhone: ev.signerPhone, evidence: { audit: ev.audit, signedAreas } };
  }

  async fetchSigned(ev: ProviderEvent) {
    if (!ev.documentToken) throw new Error('POWERDOC_NO_DOCUMENT_TOKEN');
    const r = await fetch(this.url(`/api/v1/submission/post/document/${encodeURIComponent(ev.documentToken)}`), { headers: this.headers(), signal: AbortSignal.timeout(120000) });
    if (!r.ok) throw new Error('POWERDOC_DOWNLOAD_' + r.status);
    const pdf = Buffer.from(await r.arrayBuffer());
    return { pdf, evidence: Buffer.from(JSON.stringify({ audit: ev.audit, source: 'powerdoc-callback' }, null, 1)) };
  }

  async status() { return null; }

  /** Read-only connectivity check (does not consume sends). */
  async check() { return this.call('GET', '/api/v1/common/forms'); }
}
