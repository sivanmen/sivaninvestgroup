// Admin "Connections": the owner enters API keys in the admin screen (HTTPS, password + TOTP, fresh TOTP code
// to change a key). Values are encrypted on disk and are never returned to the browser, logged or audited.
import fs from 'node:fs';
import crypto from 'node:crypto';
import { cfg, settings, CONNECTIONS_FILE, readConnections, applyConnections } from '../config.ts';
import { HttpError } from './apps.ts';
import { randomToken } from './crypto.ts';
import { PowerDocAdapter } from '../adapters/signature.ts';

export const SECRET_NAMES: Record<string, { label: string; pattern: RegExp }> = {
  RESEND_API_KEY: { label: 'Resend · מפתח API (שליחת מיילים)', pattern: /^re_[A-Za-z0-9_]{10,200}$/ },
  POWERDOC_API_KEY: { label: 'PowerDoc · API Key', pattern: /^[A-Za-z0-9._~+\/=-]{8,400}$/ },
  POWERDOC_ACCOUNT_TOKEN: { label: 'PowerDoc · AccountToken', pattern: /^[A-Za-z0-9._~+\/=-]{8,400}$/ },
  WA_ACCESS_TOKEN: { label: 'WhatsApp Cloud API · System User Token', pattern: /^[A-Za-z0-9_-]{20,600}$/ },
  WA_PHONE_NUMBER_ID: { label: 'WhatsApp · Phone number ID (מזהה API, לא מספר הטלפון)', pattern: /^\d{8,25}$/ },
  RECAPTCHA_SECRET: { label: 'Google reCAPTCHA v3 · Secret key', pattern: /^[A-Za-z0-9_-]{30,60}$/ },
};
const SETTING_NAMES = new Set(['mail_provider', 'signature_provider', 'powerdoc', 'signed_date_mode']);   // real_assets / signing_assets_sha256 are set by the upload route only

export function writeConnections(next: { secrets: Record<string, string>; settings: Record<string, any> }) {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', cfg.dataKey, iv);
  const ct = Buffer.concat([c.update(JSON.stringify(next), 'utf8'), c.final()]);
  const tmp = CONNECTIONS_FILE + '.tmp';
  fs.writeFileSync(tmp, Buffer.concat([iv, c.getAuthTag(), ct]), { mode: 0o600 });
  fs.renameSync(tmp, CONNECTIONS_FILE);
  applyConnections();
}

/** Which keys are set and where they come from. Never the values. */
export function connectionStatus() {
  const { secrets, settings: o } = readConnections();
  const live: Record<string, string> = { RESEND_API_KEY: cfg.resendKey, POWERDOC_API_KEY: cfg.powerdoc.apiKey, POWERDOC_ACCOUNT_TOKEN: cfg.powerdoc.accountToken,
    WA_ACCESS_TOKEN: cfg.wa.token, WA_PHONE_NUMBER_ID: cfg.wa.phoneNumberId, RECAPTCHA_SECRET: cfg.recaptchaSecret };
  return {
    secrets: Object.entries(SECRET_NAMES).map(([name, d]) => ({ name, label: d.label, set: !!live[name], source: secrets[name] ? 'admin' : live[name] ? 'server' : '' })),
    settings: {
      mail_provider: settings.mail.provider, signature_provider: settings.signature.provider,
      powerdoc: { area_template_id: settings.signature.powerdoc.area_template_id || '', eot_signed_form_id: settings.signature.powerdoc.eot_signed_form_id || '', send_mode: settings.signature.powerdoc.send_mode || 'link',
        provider_target: settings.signature.powerdoc.provider_target || 'Email', email_notification: settings.signature.powerdoc.email_notification || 'None' },
      signed_date_mode: settings.signature.signed_date_mode || 'send_date',
      live_allowlist: cfg.production ? null : settings.mail.live_allowlist || [], production: cfg.production, overrides: Object.keys(o),
    },
  };
}

export function setSecret(name: string, value: string) {
  const d = SECRET_NAMES[name];
  if (!d) throw new HttpError(422, 'unknown_connection');
  const v = String(value || '').trim();
  if (v && !d.pattern.test(v)) throw new HttpError(422, 'connection_format');
  const cur = readConnections();
  if (v) cur.secrets[name] = v; else delete cur.secrets[name];
  // PowerDoc callbacks: a random static token is generated once on the server (PowerDoc sends it back in the "token" header)
  if (name.startsWith('POWERDOC_') && !cur.secrets.POWERDOC_CALLBACK_TOKEN && !cfg.powerdoc.callbackToken) cur.secrets.POWERDOC_CALLBACK_TOKEN = randomToken(32);
  writeConnections(cur);
}

export function setSetting(name: string, value: any) {
  if (!SETTING_NAMES.has(name)) throw new HttpError(422, 'unknown_setting');
  const cur = readConnections();
  if (name === 'mail_provider') { if (!['mock', 'sendmail', 'resend'].includes(value)) throw new HttpError(422, 'bad_value'); }
  if (name === 'signature_provider') {
    if (!['mock', 'powerdoc'].includes(value)) throw new HttpError(422, 'bad_value');
    if (value === 'mock' && cfg.production) throw new HttpError(422, 'mock_not_allowed_in_production');
  }
  if (name === 'powerdoc') {
    const v = value || {};
    const clean: any = {};
    for (const k of ['area_template_id', 'eot_signed_form_id']) if (k in v) { const s = String(v[k] || '').trim(); if (s && !/^[A-Za-z0-9-]{1,80}$/.test(s)) throw new HttpError(422, 'bad_value'); clean[k] = s; }
    if ('send_mode' in v) { if (!['provider', 'link'].includes(v.send_mode)) throw new HttpError(422, 'bad_value'); clean.send_mode = v.send_mode; }
    if ('provider_target' in v) { if (!['Email', 'Phone', 'PhoneAndEmail'].includes(v.provider_target)) throw new HttpError(422, 'bad_value'); clean.provider_target = v.provider_target; }
    if ('email_notification' in v) { if (!['None', 'WithoutSignedFile', 'WithSignedFile'].includes(v.email_notification)) throw new HttpError(422, 'bad_value'); clean.email_notification = v.email_notification; }
    value = { ...(cur.settings.powerdoc || {}), ...clean };
  }
  if (name === 'signed_date_mode') { if (!['send_date', 'completion'].includes(value)) throw new HttpError(422, 'bad_value'); }
  cur.settings[name] = value;
  writeConnections(cur);
}

/** Read-only connection checks: nothing is sent and no PowerDoc send is consumed. */
export async function testConnection(name: string) {
  if (name === 'resend') {
    if (!cfg.resendKey) return { ok: false, detail: 'חסר מפתח Resend' };
    const r = await fetch('https://api.resend.com/domains', { headers: { Authorization: `Bearer ${cfg.resendKey}` }, signal: AbortSignal.timeout(15000) }).catch(() => null);
    if (!r) return { ok: false, detail: 'אין תקשורת עם Resend' };
    const j: any = await r.json().catch(() => ({}));
    if (!r.ok) return { ok: false, detail: `Resend החזיר ${r.status}${r.status === 401 || r.status === 403 ? ' (מפתח לא תקין או מוגבל לשליחה בלבד)' : ''}` };
    const dom = (j.data || []).find((d: any) => d.name === 'sivaninvestgroup.com');
    return { ok: !!dom && dom.status === 'verified', detail: dom ? `הדומיין sivaninvestgroup.com: ${dom.status}` : 'הדומיין sivaninvestgroup.com לא נמצא בחשבון' };
  }
  if (name === 'powerdoc') {
    if (!cfg.powerdoc.apiKey || !cfg.powerdoc.accountToken) return { ok: false, detail: 'חסרים API Key ו/או AccountToken' };
    try {
      const j: any = await new PowerDocAdapter().check();
      const forms = Array.isArray(j) ? j : j.forms || j.data || j.result || [];
      return { ok: true, detail: `החיבור תקין. נמצאו ${Array.isArray(forms) ? forms.length : '?'} תבניות בחשבון.`, forms: Array.isArray(forms) ? forms.slice(0, 50).map((f: any) => ({ id: f.id ?? f.signedFormId ?? f.formId, name: f.name ?? f.formName ?? f.displayName })) : [] };
    } catch (e: any) { return { ok: false, detail: String(e.message || e).slice(0, 200) }; }
  }
  if (name === 'whatsapp') {
    if (!cfg.wa.token || !cfg.wa.phoneNumberId) return { ok: false, detail: 'חסרים Token ו/או Phone number ID' };
    const r = await fetch(`https://graph.facebook.com/${settings.whatsapp.graph_version}/${encodeURIComponent(cfg.wa.phoneNumberId)}?fields=display_phone_number,verified_name,quality_rating`, { headers: { Authorization: `Bearer ${cfg.wa.token}` }, signal: AbortSignal.timeout(15000) }).catch(() => null);
    if (!r) return { ok: false, detail: 'אין תקשורת עם Meta' };
    const j: any = await r.json().catch(() => ({}));
    if (!r.ok) return { ok: false, detail: `Meta החזיר ${r.status}: ${j?.error?.message || ''}`.slice(0, 200) };
    return { ok: true, detail: `מספר: ${j.display_phone_number} · ${j.verified_name || ''}` };
  }
  throw new HttpError(422, 'unknown_connection');
}
