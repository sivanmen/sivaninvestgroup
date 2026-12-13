// WhatsApp Business (official Cloud API) adapter. Sends an approved *template* only, in the
// client's language, with a URL button to the same envelope gateway. Never attaches documents.
import fs from 'node:fs';
import path from 'node:path';
import { PRIVATE_DIR, cfg, settings } from '../config.ts';
import { randomToken } from '../lib/crypto.ts';

export type WaInvite = { to: string; lang: 'he' | 'en'; firstName: string; buttonSuffix: string; idempotencyKey: string };

export class WaBlocked extends Error { code: string; constructor(code: string) { super('BLOCKED: ' + code); this.code = code; } }

export interface WhatsAppAdapter { name: string; live: boolean; sendInvite(m: WaInvite): Promise<{ providerId: string }>; check(): Promise<any> }

/** Preconditions shared by all adapters: opt-in, template configured, sender verified. */
export function waPreconditions(optIn: boolean, lang: 'he' | 'en') {
  if (!optIn) throw new WaBlocked('no_wa_opt_in');
  const t = settings.whatsapp.templates?.[lang];
  if (!t?.name) throw new WaBlocked('template_not_configured');
  if (settings.whatsapp.provider === 'cloud' && !settings.whatsapp.template_approved?.[lang]) throw new WaBlocked('template_not_approved');
  return t;
}

export class MockWhatsApp implements WhatsAppAdapter {
  name = 'mock-whatsapp'; live = false;
  static failNext = false;
  async check() { return { mode: 'mock', sender: settings.whatsapp.sender_display }; }
  async sendInvite(m: WaInvite) {
    if (MockWhatsApp.failNext) { MockWhatsApp.failNext = false; throw new Error('MOCK_WA_FAILURE'); }
    const t = settings.whatsapp.templates[m.lang];
    const id = `mock-wa-${Date.now()}-${randomToken(6)}`;
    const dir = path.join(PRIVATE_DIR, 'outbox-mock');
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    fs.writeFileSync(path.join(dir, id + '.json'), JSON.stringify({ id, channel: 'whatsapp', template: t, to: m.to, params: [m.firstName], button_url_suffix: m.buttonSuffix }, null, 1), { mode: 0o600 });
    return { providerId: id };
  }
}

export class CloudWhatsApp implements WhatsAppAdapter {
  name = 'whatsapp-cloud'; live = true;
  base() {
    if (!cfg.wa.phoneNumberId || !cfg.wa.token) throw new WaBlocked('credentials_missing');
    return `https://graph.facebook.com/${settings.whatsapp.graph_version}/${encodeURIComponent(cfg.wa.phoneNumberId)}`;
  }
  /** Verify the configured phone_number_id really is the approved sender (+972559210057). */
  async check() {
    const r = await fetch(this.base() + '?fields=display_phone_number,verified_name,quality_rating,code_verification_status', { headers: { Authorization: `Bearer ${cfg.wa.token}` } });
    const j: any = await r.json();
    if (!r.ok) throw new WaBlocked('graph_error:' + (j?.error?.message || r.status));
    const digits = String(j.display_phone_number || '').replace(/\D/g, '');
    if (digits !== settings.whatsapp.sender_display.replace(/\D/g, '')) throw new WaBlocked('sender_number_mismatch');
    return j;
  }
  async sendInvite(m: WaInvite) {
    const t = settings.whatsapp.templates[m.lang];
    const body = {
      messaging_product: 'whatsapp', recipient_type: 'individual', to: m.to.replace(/^\+/, ''), type: 'template',
      biz_opaque_callback_data: m.idempotencyKey.slice(0, 512),
      template: {
        name: t.name, language: { code: t.language },
        components: [
          { type: 'body', parameters: [{ type: 'text', text: m.firstName.slice(0, 60) }] },
          { type: 'button', sub_type: 'url', index: '0', parameters: [{ type: 'text', text: m.buttonSuffix }] },
        ],
      },
    };
    const r = await fetch(this.base() + '/messages', { method: 'POST', headers: { Authorization: `Bearer ${cfg.wa.token}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const j: any = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error('WA_' + r.status + ':' + (j?.error?.message || 'error'));
    return { providerId: j?.messages?.[0]?.id || 'unknown' };
  }
}

export function whatsappAdapter(): WhatsAppAdapter {
  return settings.whatsapp.provider === 'cloud' ? new CloudWhatsApp() : new MockWhatsApp();
}
