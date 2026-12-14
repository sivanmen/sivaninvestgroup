// Shared validation + condition rules. Imported by the browser form AND the server
// (the server re-validates everything; the browser copy is only for UX).
// No secrets, no I/O.

export const PHONE_RE = /^\+[1-9]\d{7,14}$/;
export const EMAIL_RE = /^[^\s@<>()",;]{1,64}@[A-Za-z0-9.-]{1,190}\.[A-Za-z]{2,24}$/;
const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

export function isEmpty(v) {
  return v === undefined || v === null || (typeof v === 'string' && v.trim() === '') || (Array.isArray(v) && v.length === 0);
}

export function parseDate(v) {
  const m = DATE_RE.exec(v || '');
  if (!m) return null;
  const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
  if (d.getUTCFullYear() !== +m[1] || d.getUTCMonth() !== +m[2] - 1 || d.getUTCDate() !== +m[3]) return null;
  return d;
}

export function beneficiaryCount(data) {
  const n = parseInt(data.beneficiary_count, 10);
  return Number.isFinite(n) ? Math.min(Math.max(n, 1), 5) : 1;
}

/** Does a conditional field apply to this data? Fields that do not apply are deleted from the output. */
export function applies(def, data) {
  const w = def && def.when;
  if (!w) return true;
  const v = data[w.field];
  if (w.in && !w.in.includes(v)) return false;
  if (w.present && isEmpty(v)) return false;
  if (w.empty && !isEmpty(v)) return false;
  if (w.and_present && isEmpty(data[w.and_present])) return false;
  if (w.beneficiary && w.beneficiary > beneficiaryCount(data)) return false;
  return true;
}

export function ibanValid(v) {
  const s = String(v || '').replace(/\s+/g, '').toUpperCase();
  if (!/^[A-Z]{2}\d{2}[A-Z0-9]{10,30}$/.test(s)) return false;
  const r = s.slice(4) + s.slice(0, 4);
  let mod = 0;
  for (const ch of r) {
    const code = ch >= 'A' ? (ch.charCodeAt(0) - 55).toString() : ch;
    for (const d of code) mod = (mod * 10 + +d) % 97;
  }
  return mod === 1;
}

/** Israeli ID (9 digits incl. leading zeros) checksum. Applied only when country of ID is IL-shaped. */
export function israeliIdValid(v) {
  const s = String(v || '');
  if (!/^\d{5,9}$/.test(s)) return false;
  const p = s.padStart(9, '0');
  let sum = 0;
  for (let i = 0; i < 9; i++) { let x = +p[i] * ((i % 2) + 1); if (x > 9) x -= 9; sum += x; }
  return sum % 10 === 0;
}

/** Validate a single value by format. Returns an error code or null. */
export function checkFormat(format, v, ctx = {}) {
  if (isEmpty(v)) return null;
  const s = typeof v === 'string' ? v.trim() : v;
  if (typeof s === 'string' && s.length > 200) return 'too_long';
  switch (true) {
    case format === 'text': return /[<>]/.test(s) ? 'invalid_chars' : null;
    case format === 'digits_text': return /^[0-9][0-9 -]{0,33}$/.test(s) ? null : 'digits_only';
    case format === 'latin_upper': return /^[A-Za-z][A-Za-z '\-]{0,79}$/.test(s) ? null : 'latin_only';
    case format === 'email': return EMAIL_RE.test(s) ? null : 'email';
    case format === 'phone': return PHONE_RE.test(s) ? null : 'phone';
    case format === 'date': {
      const d = parseDate(s);
      if (!d) return 'date';
      if (d.getUTCFullYear() < 1900 || d.getUTCFullYear() > 2100) return 'date';
      return null;
    }
    case format === 'eur': return /^\d{1,12}(\.\d{1,2})?$/.test(String(s)) && +s > 0 ? null : 'amount';
    case format === 'percent': return /^\d{1,3}(\.\d{1,4})?$/.test(String(s)) && +s >= 0 && +s <= 100 ? null : 'percent';
    case format === 'int': return /^\d{1,3}$/.test(String(s)) && +s > 0 ? null : 'int';
    case format === 'iban': return ibanValid(s) ? null : 'iban';
    case format === 'bic': return /^[A-Za-z]{6}[A-Za-z0-9]{2}([A-Za-z0-9]{3})?$/.test(s) ? null : 'bic';
    case format === 'yesno': return ['yes', 'no'].includes(s) ? null : 'choice';
    case format === 'country': return ctx.countries && !ctx.countries[s] ? 'choice' : null;
    case format === 'countries': return Array.isArray(s) && s.length && s.every((c) => !ctx.countries || ctx.countries[c]) ? null : 'choice';
    case format.startsWith('enum:'): {
      const list = ctx.enums && ctx.enums[format.slice(5)];
      return list && !list[s] ? 'choice' : null;
    }
    default: return null;
  }
}

/**
 * Validate data for a phase.
 *  phase 'submit' -> client-required fields only (optional/admin fields never become mandatory here)
 *  phase 'issue'  -> submit + issue requirements (admin readiness)
 * Returns { errors: {key: code}, blockers: [ {key, code} ] }.
 */
export function validate(fields, data, phase, ctx = {}) {
  const errors = {};
  const phases = phase === 'issue' ? ['submit', 'issue'] : ['submit'];
  for (const [key, def] of Object.entries(fields)) {
    if (def.source === 'process' && def.phase !== 'submit') continue;
    if (def.source === 'config') continue;
    if (!applies(def, data)) continue;
    if (key === 'total_share' || key === 'passport_file') continue;
    const v = data[key];
    if (def.process_only) {
      if (key.startsWith('decl_') && phases.includes(def.phase) && v !== true) errors[key] = 'required';
      continue;
    }
    if (isEmpty(v)) {
      if (phases.includes(def.phase) && !(phase === 'submit' && def.source === 'admin')) errors[key] = 'required';
      continue;
    }
    const e = checkFormat(def.format, v, ctx);
    if (e) errors[key] = e;
  }
  // cross-field rules
  const today = ctx.today || new Date().toISOString().slice(0, 10);
  if (data.birth_date && parseDate(data.birth_date) && data.birth_date > today) errors.birth_date = 'future';
  if (data.passport_expiry && data.passport_issue && data.passport_expiry <= data.passport_issue) errors.passport_expiry = 'before_issue';
  if (data.passport_expiry && parseDate(data.passport_expiry) && data.passport_expiry < today) errors.passport_expiry = 'expired';
  if (isEmpty(data.iban) && isEmpty(data.account_number)) errors.account_number = errors.account_number || 'iban_or_account';
  if (data.nominate === 'yes') {
    let total = 0;
    for (let n = 1; n <= beneficiaryCount(data); n++) total += parseFloat(data[`beneficiary_${n}_share`] || '0') || 0;
    if (Math.abs(total - 100) > 0.001) errors.total_share = 'must_be_100';
  }
  if (data.us_person === 'no' && (data.us_citizen === 'yes' || data.green_card === 'yes')) errors.us_person = 'inconsistent_us';
  return { errors };
}

/** Effective canonical values: conditional fields that do not apply are removed. */
export function effective(fields, data) {
  const out = {};
  for (const [key, def] of Object.entries(fields)) {
    if (!applies(def, data)) continue;
    if (data[key] !== undefined) out[key] = data[key];
  }
  if (data.nominate === 'yes') {
    let total = 0;
    for (let n = 1; n <= beneficiaryCount(data); n++) total += parseFloat(data[`beneficiary_${n}_share`] || '0') || 0;
    out.total_share = String(Math.round(total * 100) / 100);
  } else {
    delete out.total_share;
  }
  return out;
}
