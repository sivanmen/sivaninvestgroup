// Mapping, enums, form steps and value formatting for the PDF and messages.
import fs from 'node:fs';
import path from 'node:path';
import { ROOT, settings } from '../config.ts';
import { effective, validate as sharedValidate, isEmpty } from '../../public/shared/rules.js';
import { sha256 } from './crypto.ts';

const read = (p: string) => JSON.parse(fs.readFileSync(path.join(ROOT, p), 'utf8'));
export const MAPPING = read('spec/Harmony-Mapping.json');
export const FIELDS: Record<string, any> = MAPPING.fields;

/** Israeli banks (incl. digital) for the bank dropdown. code = bank code as used by Israeli banks (blank when not certain). */
export const BANKS_IL: Record<string, { he: string; en: string; code: string }> = {
  leumi: { he: 'בנק לאומי', en: 'Bank Leumi', code: '10' },
  hapoalim: { he: 'בנק הפועלים', en: 'Bank Hapoalim', code: '12' },
  discount: { he: 'בנק דיסקונט', en: 'Israel Discount Bank', code: '11' },
  mizrahi: { he: 'בנק מזרחי טפחות', en: 'Mizrahi Tefahot Bank', code: '20' },
  fibi: { he: 'הבנק הבינלאומי הראשון', en: 'First International Bank of Israel', code: '31' },
  mercantile: { he: 'בנק מרכנתיל דיסקונט', en: 'Mercantile Discount Bank', code: '17' },
  jerusalem: { he: 'בנק ירושלים', en: 'Bank of Jerusalem', code: '54' },
  massad: { he: 'בנק מסד', en: 'Bank Massad', code: '46' },
  yahav: { he: 'בנק יהב', en: 'Bank Yahav', code: '04' },
  otsar: { he: 'בנק אוצר החייל', en: 'Bank Otsar Ha-Hayal', code: '14' },
  pagi: { he: 'בנק פאגי', en: 'Bank PAGI', code: '52' },
  union: { he: 'בנק איגוד', en: 'Union Bank of Israel', code: '13' },
  onezero: { he: 'וואן זירו (ONE ZERO) · בנק דיגיטלי', en: 'ONE ZERO Digital Bank', code: '18' },
  esh: { he: 'בנק אש ישראל · בנק דיגיטלי', en: 'Esh Bank of Israel (digital)', code: '' },
  postal: { he: 'בנק הדואר', en: 'Israel Postal Bank', code: '09' },
  citibank: { he: 'סיטיבנק', en: 'Citibank', code: '22' },
  hsbc: { he: 'HSBC', en: 'HSBC', code: '23' },
  other: { he: 'אחר (כתיבה חופשית)', en: 'Other (type the name)', code: '' },
};
// bank_choice: client picks from BANKS_IL; bank_name keeps the PDF value (per language when a known bank is chosen)
FIELDS.bank_choice = { format: 'enum:banks_il', labels: { he: 'בנק', en: 'Bank' }, phase: 'never', source: 'client', process_only: true, targets: [] };
// passport upload is optional (Sivan, 13.12.2026): never required at submit or issue
if (FIELDS.passport_file) FIELDS.passport_file.phase = 'never';

/** Values pre-filled in the client form (the client can change them). */
export const FORM_DEFAULTS: Record<string, string> = {
  bank_country: 'IL', us_citizen: 'no', us_tax: 'no', green_card: 'no', us_person: 'no', tax_1_country: 'IL', pep: 'no',
};
export const COUNTRIES: Record<string, { he: string; en: string }> = read('spec/countries.json');
const ENUMS_BASE = read('spec/enums.json');
export const ENUMS: Record<string, Record<string, any>> = {
  ...ENUMS_BASE,
  projects: Object.fromEntries(settings.projects.map((p: any) => [p.id, { he: p.he, en: p.en }])),
  banks_il: BANKS_IL,
};
export const CONTENT_VERSION = 'harmony-v5:' + MAPPING.template.sha256.slice(0, 12) + ':form-13';
export const CTX = { enums: ENUMS, countries: COUNTRIES };

/** 13 client steps (Form.md). Each lists canonical keys in display order. */
export const STEPS = [
  // Step 1 identifies who is filling the form; from here on every completed step is saved as a draft.
  { id: 'contact', he: 'פרטים ליצירת קשר', en: 'Your contact details', keys: ['first_name', 'last_name', 'mobile', 'email', 'wa_opt_in'] },
  { id: 'track', he: 'בחירת מסלול', en: 'Choose a track', keys: ['project', 'track', 'amount'] },
  { id: 'personal', he: 'פרטים אישיים', en: 'Personal details', keys: ['full_name', 'id_number', 'birth_date', 'gender', 'marital_status'] },
  { id: 'background', he: 'לידה, אזרחות ועיסוק', en: 'Birth, citizenship and occupation', keys: ['birth_place', 'citizenships', 'occupation'] },
  { id: 'address', he: 'כתובת מגורים', en: 'Residential address', keys: ['street', 'entrance', 'floor', 'flat', 'city', 'postal_code', 'country'] },
  { id: 'passport', he: 'דרכון', en: 'Passport', keys: ['passport_first', 'passport_last', 'passport_number', 'passport_country', 'passport_issue', 'passport_expiry', 'passport_file'] },
  { id: 'bank', he: 'חשבון בנק להחזר', en: 'Bank account for repayment', keys: ['account_holder', 'bank_country', 'bank_choice', 'bank_name', 'bank_code', 'branch', 'account_number', 'iban', 'bic'] },
  { id: 'deal', he: 'פרטי עסקה (אופציונלי)', en: 'Deal details (optional)', keys: ['property_id', 'purchase_price', 'seller', 'client_notes'] },
  { id: 'fatca', he: 'הצהרת מס · ארה״ב', en: 'Tax status · United States', keys: ['us_citizen', 'us_tax', 'green_card', 'us_person'] },
  { id: 'tax', he: 'תושבויות מס', en: 'Tax residencies', keys: ['tax_1_country', 'tax_1_tin', 'tax_1_reason', 'tax_2_country', 'tax_2_tin', 'tax_2_reason'] },
  { id: 'aml', he: 'מקור הכספים', en: 'Source of funds', keys: ['wealth', 'purpose', 'transfer_source', 'pep', 'pep_details'] },
  { id: 'beneficiaries', he: 'מוטבים', en: 'Beneficiaries', keys: ['nominate', 'beneficiary_count',
    ...[1, 2, 3, 4, 5].flatMap((n) => ['name', 'id', 'dob', 'relation', 'sex', 'share'].map((s) => `beneficiary_${n}_${s}`))] },
  { id: 'confirm', he: 'הצהרות ושליחה', en: 'Declarations and submit', keys: ['decl_accuracy', 'decl_understanding', 'decl_privacy', 'decl_esign'] },
];
// Client may suggest deal details for track D; they remain optional at submit (admin completes before issue).
export const CLIENT_OPTIONAL_ADMIN_KEYS = new Set(['property_id', 'purchase_price', 'seller']);
export const CLIENT_KEYS = new Set(STEPS.flatMap((s) => s.keys).concat(['client_language']));
export const ADMIN_EDITABLE = new Set(Object.keys(FIELDS).filter((k) => !['application_id', 'signature', 'signed_date', 'officer', 'approved_date', 'officer_signature', 'total_share', 'passport_file'].includes(k) && !k.startsWith('decl_')));

export function formSchema() {
  const fields: any = {};
  for (const s of STEPS) for (const k of s.keys) {
    const d = FIELDS[k];
    fields[k] = { format: d.format, labels: d.labels, phase: CLIENT_OPTIONAL_ADMIN_KEYS.has(k) ? 'never' : d.phase, when: d.when, source: CLIENT_OPTIONAL_ADMIN_KEYS.has(k) ? 'client' : d.source, process_only: !!d.process_only };
  }
  fields.client_language = FIELDS.client_language;
  return { content_version: CONTENT_VERSION, steps: STEPS, fields, enums: ENUMS, countries: COUNTRIES, defaults: FORM_DEFAULTS };
}

/** Server-side validation for a phase. Submit uses the client view (admin fields are never mandatory at submit). */
export function validateData(data: any, phase: 'submit' | 'issue') {
  const fields = phase === 'submit' ? formSchema().fields : FIELDS;
  return sharedValidate(fields, data, phase, { ...CTX, today: israelDateISO() }).errors as Record<string, string>;
}

export function sanitizeClientData(input: any) {
  const out: any = {};
  for (const k of CLIENT_KEYS) {
    if (!(k in input)) continue;
    let v = input[k];
    if (k.startsWith('decl_') || k === 'wa_opt_in') { out[k] = v === true || v === 'true'; continue; }
    if (FIELDS[k]?.format === 'countries') { out[k] = Array.isArray(v) ? v.map(String).slice(0, 6) : []; continue; }
    if (typeof v === 'number') v = String(v);
    if (typeof v !== 'string') continue;
    v = v.normalize('NFC').replace(/[\u0000-\u001f​-‏‪-‮⁦-⁩]/g, '').trim();
    if (FIELDS[k]?.format === 'email') v = v.toLowerCase();
    if (FIELDS[k]?.format === 'phone') v = v.replace(/[\s\-()]/g, '');
    if (['iban', 'bic'].includes(FIELDS[k]?.format)) v = v.replace(/\s+/g, '').toUpperCase();
    out[k] = v;
  }
  return out;
}

// ---- dates / time zone ---------------------------------------------------------------
export function israelParts(d = new Date()) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Jerusalem', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
    .formatToParts(d).map((x) => [x.type, x.value]));
  return p as any;
}
export const israelDate = (d = new Date()) => { const p = israelParts(d); return `${p.day}/${p.month}/${p.year}`; };
export const israelDateISO = (d = new Date()) => { const p = israelParts(d); return `${p.year}-${p.month}-${p.day}`; };

// ---- formatting ---------------------------------------------------------------------------
const fmtDate = (v: string) => { const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(v); return m ? `${m[3]}/${m[2]}/${m[1]}` : v; };
const fmtEur = (v: string) => Number(v).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const fmtPct = (v: string) => Number(v).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + '%';

export function formatValue(key: string, v: any, lang: 'he' | 'en'): string {
  const d = FIELDS[key];
  if (!d || isEmpty(v)) return '';
  const f: string = d.format;
  if (f === 'empty') return '';
  if (f === 'date') return fmtDate(v);
  if (f === 'eur') return fmtEur(v);
  if (f === 'percent') return fmtPct(v);
  if (f === 'yesno') return ENUMS.yesno[v]?.[lang] ?? '';
  if (f === 'country') return COUNTRIES[v]?.[lang] ?? '';
  if (f === 'countries') return (v as string[]).map((c) => COUNTRIES[c]?.[lang] ?? c).join(', ');
  if (f.startsWith('enum:')) return ENUMS[f.slice(5)]?.[v]?.[lang] ?? '';
  if (f === 'latin_upper') return String(v).toUpperCase();
  if (f === 'iban') return String(v).replace(/(.{4})/g, '$1 ').trim();
  if (f === 'bic') return String(v).toUpperCase();
  return String(v); // text, digits_text (leading zeros kept), phone, email, int: as entered
}

/**
 * Build {targetName: display string} for the whole document.
 * enOverrides: separately approved English spellings for the English section (no invented transliteration).
 */
export const signedDateIsSendDate = () => (settings.signature?.signed_date_mode || 'send_date') === 'send_date';

export function buildRendered(data: any, opts: { enOverrides?: Record<string, { value: string; approved: boolean }>; approvedDateIL?: string }) {
  const eff = effective(FIELDS, data);
  const out: Record<string, string> = {};
  const officer = settings.officer;
  for (const [key, def] of Object.entries(FIELDS)) {
    for (const t of def.targets) {
      const lang = t.lang as 'he' | 'en';
      let val = '';
      if (key === 'officer') val = lang === 'he' ? `${officer.name_he}, ${officer.role_he}` : `${officer.name_en}, ${officer.role_en}`;
      else if (key === 'approved_date') val = opts.approvedDateIL || '';
      // the investor's signing date defaults to the day the document is sent (approved) for signature
      else if (key === 'signed_date') val = signedDateIsSendDate() ? opts.approvedDateIL || '' : '';
      else if (['application_id', 'signature', 'officer_signature'].includes(key)) val = '';
      else if (key in eff) {
        const ov = lang === 'en' ? opts.enOverrides?.[key] : undefined;
        val = ov && ov.approved && ov.value ? ov.value : formatValue(key, eff[key], lang);
        if (key === 'bank_name' && BANKS_IL[eff.bank_choice] && eff.bank_choice !== 'other') val = BANKS_IL[eff.bank_choice][lang];
      }
      out[t.name] = val;
    }
  }
  return out;
}

export function dataHash(data: any) {
  const keys = Object.keys(data).sort();
  return sha256(JSON.stringify(keys.map((k) => [k, data[k]])));
}

/** Rows for the internal review table: [key, label_he, value] */
export function reviewRows(data: any) {
  const eff = effective(FIELDS, data);
  const rows: { key: string; label: string; value: string; section?: string }[] = [];
  for (const s of STEPS) for (const k of s.keys) {
    if (k === s.keys[0]) rows.push({ key: '', label: '', value: '', section: s.he });
    if (k === 'passport_file') { rows.push({ key: k, label: FIELDS[k].labels.he, value: data.passport_file ? 'הועלה (מסמך פרטי, צפייה בממשק בלבד)' : 'לא הועלה (לא חובה)' }); continue; }
    if (!(k in eff)) continue;
    const def = FIELDS[k];
    let value = def.process_only ? (eff[k] === true ? 'כן' : eff[k] === false ? 'לא' : String(eff[k] ?? '')) : formatValue(k, eff[k], 'he');
    if (k === 'track') value = `${eff[k]} · ${ENUMS.track[eff[k]]?.name_he ?? ''}`;
    rows.push({ key: k, label: def.labels.he, value: value || '—' });
  }
  if (eff.total_share) rows.push({ key: 'total_share', label: FIELDS.total_share.labels.he, value: formatValue('total_share', eff.total_share, 'he') });
  return rows;
}

/** Issue readiness blockers per track (no optional field becomes mandatory at submit). */
export function readiness(app: any, data: any, extra: { assetsReal: boolean; enOverrides: any; pendingReconfirm: boolean }) {
  const blockers: { code: string; detail?: string }[] = [];
  const errs = validateData(data, 'issue');
  for (const [k, code] of Object.entries(errs)) blockers.push({ code: 'field', detail: `${k}:${code}` });
  if (!settings.officer.role_approved) blockers.push({ code: 'officer_role_not_approved' });
  if (!extra.assetsReal) blockers.push({ code: 'signing_assets_demo' });
  if (extra.pendingReconfirm) blockers.push({ code: 'declaration_change_needs_client_reconfirm' });
  // Hebrew free text needs a separately approved Latin spelling for the English half (no invented transliteration)
  const ov = extra.enOverrides || {};
  const eff = effective(FIELDS, data);
  for (const k of Object.keys(FIELDS)) {
    if (FIELDS[k].format !== 'text' || !/[\u0590-\u05FF]/.test(String(eff[k] ?? ''))) continue;
    if (k === 'bank_name' && BANKS_IL[eff.bank_choice] && eff.bank_choice !== 'other') continue;   // both languages come from the bank list
    if (!ov[k] || !ov[k].approved || !String(ov[k].value || '').trim()) blockers.push({ code: 'en_spelling_unapproved', detail: k });
  }
  if (app.manual_review) blockers.push({ code: 'manual_review', detail: app.manual_review });
  return blockers;
}
