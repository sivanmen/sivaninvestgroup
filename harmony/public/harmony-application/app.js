// HARMONY onboarding form — 13 steps, Hebrew/English, schema-driven (GET /harmony-api/form-schema).
// The browser validation is for convenience only; the server validates everything again.
// The answers stay in sessionStorage of this tab, and each completed step is also saved on the server as a draft
// (so an unfinished form is not lost). The passport file is never stored in a draft.
import { validate, applies, beneficiaryCount, isEmpty } from '/harmony-shared/rules.js';

const API = '/harmony-api';
const KEY = 'harmony-draft-v2';
const $ = (s, el = document) => el.querySelector(s);
const h = (tag, attrs = {}, ...kids) => {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === false || v === null || v === undefined) continue;
    if (k === 'class') el.className = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'text') el.textContent = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const c of kids.flat()) if (c !== null && c !== undefined && c !== false) el.append(c.nodeType ? c : document.createTextNode(String(c)));
  return el;
};

const T = {
  he: {
    title: 'HARMONY · טופס הצטרפות', eyebrow: 'HARMONY Trust Fund', h1: 'טופס הצטרפות דיגיטלי',
    lede: 'כ־10 דקות, 13 שלבים קצרים. אפשר לחזור לכל שלב לפני השליחה. בסיום נבדוק את הפרטים ונשלח אליך את המסמך לחתימה.',
    need: 'כדאי שיהיו לידך', needs: ['פרטי הדרכון (אפשר לצרף צילום, לא חובה)', 'פרטי חשבון הבנק להחזר', 'מספרי זיהוי של המוטבים, אם יש'],
    start: 'התחלה', resume: 'המשך מהמקום שעצרת', restart: 'התחלה מחדש',
    stepOf: (i, n) => `שלב ${i} מתוך ${n}`, next: 'המשך', back: 'חזרה', submit: 'שליחה לבדיקה', sending: 'שולח…',
    optional: 'אופציונלי', choose: 'בחירה…', none: 'ללא', yes: 'כן', no: 'לא',
    verify: 'שליחת קוד', verifyAgain: 'שליחה חוזרת', confirm: 'אישור', codeLabel: 'קוד בן 6 ספרות', verified: '✓ אומת',
    codeSentEmail: 'שלחנו קוד לכתובת המייל.', codeSentPhone: 'שלחנו קוד לנייד.', demoCode: (c) => `סביבת בדיקות · קוד הדגמה: ${c}`,
    phoneUnavailable: 'אימות הנייד אינו זמין כרגע. נאמת אותו מולך לפני שליחת המסמך לחתימה.',
    mustVerify: 'יש לאמת את הפרט לפני שממשיכים.',
    addCountry: 'הוספת אזרחות', fileTitle: 'גרירת קובץ או לחיצה לבחירה', fileSub: 'PDF, JPG או PNG · עד 8MB · נשמר באופן פרטי ואינו מוטמע במסמך',
    fileReplace: 'החלפת קובץ', ben: (n) => `מוטב ${n}`, total: (t) => `סה״כ חלוקה: ${t}%`, addTax: 'מדינת מס נוספת (אם יש)',
    reviewTitle: 'בדיקה אחרונה', reviewSub: 'עברו על הפרטים. אפשר לערוך כל חלק לפני השליחה.', edit: 'עריכה',
    docTitle: 'המסמך והחתימה', docProject: 'פרויקט', docDate: 'תאריך הגשה',
    docSign: 'החתימה: לאחר שנבדוק ונאשר את הפרטים, יישלח אליך קישור מאובטח לחתימה דיגיטלית על מסמך ההצטרפות המלא (14 עמודים). תאריך החתימה ומספר הבקשה ימולאו במסמך אוטומטית.',
    bankOther: 'שם הבנק',
    declTitle: 'הצהרות',
    decl: {
      decl_accuracy: 'אני מאשר/ת שכל המידע שמסרתי נכון ומלא, ואעדכן על כל שינוי.',
      decl_understanding: 'קראתי והבנתי שהגשת הטופס היא שלב בבדיקת ההצטרפות בלבד. היא אינה מהווה הסכם, אינה התחייבות להשקעה ואינה אישור לקבלת כספים.',
      decl_privacy: 'אני מסכים/ה לאיסוף המידע ולשמירתו לצורך בדיקת ההצטרפות, זיהוי, ציות לדין וחתימה על המסמכים.',
      decl_esign: 'אני מסכים/ה לקבל את המסמך ולחתום עליו באופן אלקטרוני.',
    },
    waOptIn: 'אני מסכים/ה לקבל הודעות שירות על המסמך ב־WhatsApp, מהמספר הרשמי של SivanInvest.',
    doneTitle: 'הטופס התקבל', doneText: 'תודה. הצוות שלנו יבדוק את הפרטים וייצור איתך קשר. מסמך לחתימה יישלח רק לאחר הבדיקה והאישור.',
    receipt: 'מספר אסמכתה', newForm: 'טופס חדש',
    draftNote: 'הפרטים שתמלא/י נשמרים אצלנו בכל מעבר שלב, כדי שנוכל לחזור אליך ולהמשיך גם אם לא סיימת. השימוש בהם הוא לצורך הטיפול בבקשה בלבד.',
    saved: 'נשמר',
    errGeneric: 'משהו השתבש. הפרטים שלך נשמרו בלשונית זו, אפשר לנסות שוב.', errRate: 'יותר מדי ניסיונות. נסו שוב בעוד כמה דקות.',
    errFix: 'יש כמה שדות שצריך לתקן.',
    e: { required: 'שדה חובה', invalid_chars: 'התווים < ו־> אינם מותרים', digits_only: 'ספרות בלבד (אפסים מובילים נשמרים)', latin_only: 'אותיות לטיניות בלבד, כפי שבדרכון',
      email: 'כתובת מייל לא תקינה', phone: 'מספר בפורמט בינלאומי, לדוגמה ‎+972501234567', date: 'תאריך לא תקין', amount: 'סכום חיובי, עד 2 ספרות אחרי הנקודה',
      percent: 'אחוז בין 0 ל־100', iban: 'IBAN לא תקין', bic: 'SWIFT/BIC לא תקין', choice: 'יש לבחור מהרשימה', future: 'התאריך עתידי', before_issue: 'התוקף חייב להיות אחרי תאריך ההנפקה',
      expired: 'הדרכון אינו בתוקף', iban_or_account: 'יש למלא IBAN או מספר חשבון', must_be_100: 'סך החלוקה חייב להיות 100%', inconsistent_us: 'הסטטוס אינו תואם לתשובות הקודמות',
      too_long: 'הטקסט ארוך מדי', code_invalid: 'הקוד שגוי', code_expired: 'הקוד פג תוקף, יש לבקש קוד חדש', invalid_target: 'הפרט אינו תקין', file_too_large: 'הקובץ גדול מ־8MB', unsupported_file: 'יש להעלות PDF, JPG או PNG', rate_limited: 'יותר מדי ניסיונות. נסו שוב בעוד כמה דקות.', captcha_failed: 'לא הצלחנו לאמת שמדובר באדם. רעננו את הדף ונסו שוב.', captcha_unavailable: 'בדיקת האבטחה אינה זמינה כרגע. נסו שוב בעוד כמה דקות.' },
    hint: { passport_first: 'באותיות לטיניות, בדיוק כפי שבדרכון', passport_last: 'באותיות לטיניות, בדיוק כפי שבדרכון', full_name: 'כפי שיופיע במסמך', id_number: '9 ספרות, כולל אפסים מובילים',
      mobile: 'בפורמט בינלאומי, לדוגמה ‎+972501234567', amount: 'באירו', iban: 'לדוגמה IL62 0108 0000 0009 9999 999', account_number: 'אם אין IBAN', tax_1_reason: 'אם אין מספר מס',
      pep_details: 'תפקיד, מדינה ותקופה', occupation: 'תחום ותפקיד' },
    disclaimer: [
      'הטופס נועד לאיסוף פרטים לצורך בדיקת בקשת הצטרפות בלבד. הוא אינו מהווה הצעה לציבור, ייעוץ השקעות, שיווק השקעות או התחייבות לתשואה כלשהי.',
      'הגשת הטופס אינה מהווה הסכם, קבלת כספים או תחילת השקעה. מסמך ההצטרפות נשלח לחתימה רק לאחר בדיקה ואישור של החברה. כל השקעה כרוכה בסיכון, לרבות אובדן הקרן.',
      'המידע מועבר בחיבור מאובטח, נשמר באופן מוצפן ומשמש לבדיקת ההצטרפות, לזיהוי ולעמידה בדרישות הדין בלבד.',
      '© SivanInvest Group · HARMONY Trust Fund',
    ],
  },
  en: {
    title: 'HARMONY · Application form', eyebrow: 'HARMONY Trust Fund', h1: 'Digital application form',
    lede: 'About 10 minutes, 13 short steps. You can go back to any step before sending. We review your details and then send you the document to sign.',
    need: 'Have these ready', needs: ['Passport details (a photo is optional)', 'Bank account details for repayment', 'Beneficiaries’ ID numbers, if any'],
    start: 'Start', resume: 'Continue where you left off', restart: 'Start over',
    stepOf: (i, n) => `Step ${i} of ${n}`, next: 'Continue', back: 'Back', submit: 'Send for review', sending: 'Sending…',
    optional: 'Optional', choose: 'Choose…', none: 'None', yes: 'Yes', no: 'No',
    verify: 'Send code', verifyAgain: 'Resend', confirm: 'Confirm', codeLabel: '6-digit code', verified: '✓ Verified',
    codeSentEmail: 'We sent a code to your email.', codeSentPhone: 'We sent a code to your mobile.', demoCode: (c) => `Staging · demo code: ${c}`,
    phoneUnavailable: 'Mobile verification is not available right now. We will verify it with you before the document is sent for signature.',
    mustVerify: 'Please verify this before continuing.',
    addCountry: 'Add citizenship', fileTitle: 'Drop a file or tap to choose', fileSub: 'PDF, JPG or PNG · up to 8MB · stored privately, never embedded in the document',
    fileReplace: 'Replace file', ben: (n) => `Beneficiary ${n}`, total: (t) => `Total allocation: ${t}%`, addTax: 'Additional tax jurisdiction (if any)',
    reviewTitle: 'Final check', reviewSub: 'Review your details. You can edit any section before sending.', edit: 'Edit',
    docTitle: 'Document and signature', docProject: 'Project', docDate: 'Submission date',
    docSign: 'Signature: once we review and approve your details, you will receive a secure link to sign the full application document (14 pages) digitally. The signing date and application number are filled in automatically.',
    bankOther: 'Bank name',
    declTitle: 'Declarations',
    decl: {
      decl_accuracy: 'I confirm that all the information I provided is true and complete, and I will report any change.',
      decl_understanding: 'I have read and understand that submitting this form is only a step in reviewing my application. It is not an agreement, not a commitment to invest and not a confirmation that funds were received.',
      decl_privacy: 'I agree to the collection and storage of this information for application review, identification, legal compliance and signing the documents.',
      decl_esign: 'I agree to receive and sign the document electronically.',
    },
    waOptIn: 'I agree to receive service messages about the document on WhatsApp from SivanInvest’s official number.',
    doneTitle: 'Form received', doneText: 'Thank you. Our team will review your details and contact you. A document for signature is sent only after review and approval.',
    receipt: 'Reference', newForm: 'New form',
    draftNote: 'Your answers are saved with us each time you move to the next step, so we can get back to you and continue even if you do not finish. They are used only to handle your application.',
    saved: 'Saved',
    errGeneric: 'Something went wrong. Your details are kept in this tab; please try again.', errRate: 'Too many attempts. Please try again in a few minutes.',
    errFix: 'A few fields need your attention.',
    e: { required: 'Required', invalid_chars: 'The characters < and > are not allowed', digits_only: 'Digits only (leading zeros are kept)', latin_only: 'Latin letters only, as in the passport',
      email: 'Invalid email address', phone: 'International format, e.g. +972501234567', date: 'Invalid date', amount: 'A positive amount, up to 2 decimals',
      percent: 'A percentage between 0 and 100', iban: 'Invalid IBAN', bic: 'Invalid SWIFT/BIC', choice: 'Please choose from the list', future: 'This date is in the future', before_issue: 'Expiry must be after the issue date',
      expired: 'The passport has expired', iban_or_account: 'Enter an IBAN or an account number', must_be_100: 'The allocation must total 100%', inconsistent_us: 'This does not match your previous answers',
      too_long: 'Too long', code_invalid: 'Incorrect code', code_expired: 'The code expired; request a new one', invalid_target: 'Invalid value', file_too_large: 'The file is larger than 8MB', unsupported_file: 'Please upload a PDF, JPG or PNG', rate_limited: 'Too many attempts. Please try again in a few minutes.', captcha_failed: 'We could not verify that you are human. Please reload the page and try again.', captcha_unavailable: 'The security check is unavailable right now. Please try again in a few minutes.' },
    hint: { passport_first: 'In Latin letters, exactly as in the passport', passport_last: 'In Latin letters, exactly as in the passport', full_name: 'As it should appear in the document', id_number: 'Keep any leading zeros',
      mobile: 'International format, e.g. +972501234567', amount: 'In euro', iban: 'e.g. IL62 0108 0000 0009 9999 999', account_number: 'If you have no IBAN', tax_1_reason: 'If you have no tax ID',
      pep_details: 'Role, country and period', occupation: 'Field and role' },
    disclaimer: [
      'This form collects details for reviewing an application only. It is not a public offer, investment advice, investment marketing or a promise of any return.',
      'Submitting the form is not an agreement, a receipt of funds or the start of an investment. The application document is sent for signature only after the company reviews and approves it. Every investment involves risk, including loss of principal.',
      'Information is sent over a secure connection, stored encrypted and used only for application review, identification and legal compliance.',
      '© SivanInvest Group · HARMONY Trust Fund',
    ],
  },
};

// ---- state -------------------------------------------------------------------------------------
let S = null;            // schema
let st = load() || { lang: initialLang(), data: {}, step: -1, idem: newKey(), proofs: {} };
let file = null;         // passport File (memory only)
let errors = {};
let busy = false;
let direction = 1;
const t = () => T[st.lang];
function initialLang() { const q = new URLSearchParams(location.search).get('lang'); return q === 'en' || q === 'he' ? q : (navigator.language || '').startsWith('he') ? 'he' : 'he'; }
function newKey() { return (crypto.randomUUID ? crypto.randomUUID() : String(Date.now()) + Math.random().toString(36).slice(2)).replace(/[^A-Za-z0-9_-]/g, ''); }
function load() { try { return JSON.parse(sessionStorage.getItem(KEY)); } catch { return null; } }
function save() { try { sessionStorage.setItem(KEY, JSON.stringify(st)); } catch { /* storage full or disabled */ } }

// ---- helpers -------------------------------------------------------------------------------------
const label = (k) => (k === 'bank_name' && st.data.bank_choice === 'other' ? t().bankOther : S.fields[k]?.labels?.[st.lang] || k);
const enumOpts = (fmt) => S.enums[fmt === 'enum:gender_short' ? 'gender' : fmt.slice(5)] || {};  // full words in the form; the PDF uses the short form
const optText = (o) => (typeof o === 'object' ? o[st.lang] || o.en : String(o));
function countryList() {
  const c = Object.entries(S.countries).map(([code, n]) => [code, n[st.lang] || n.en]);
  const top = ['IL', 'GR'];
  return [...top.map((x) => c.find((y) => y[0] === x)).filter(Boolean), ...c.filter((y) => !top.includes(y[0])).sort((a, b) => a[1].localeCompare(b[1], st.lang))];
}
const isRequired = (k) => { const d = S.fields[k]; return d && d.phase === 'submit' && d.source !== 'admin'; };
function visible(k) {
  const d = S.fields[k];
  if (!d) return false;
  if (k === 'tax_2_country') return true;                  // optional add-on
  if (k === 'beneficiary_count') return st.data.nominate === 'yes';
  if (k === 'bank_choice') return st.data.bank_country === 'IL';
  if (k === 'bank_name') return st.data.bank_country !== 'IL' || st.data.bank_choice === 'other';
  return applies(d, st.data);
}
function stepFields(step) { const f = {}; for (const k of step.keys) if (S.fields[k]) f[k] = S.fields[k]; return f; }
function stepErrors(i) {
  const step = S.steps[i];
  const ctx = { enums: S.enums, countries: S.countries };
  const data = { ...st.data, passport_file: file ? 'pending' : '' };
  const { errors: e } = validate(stepFields(step), data, 'submit', ctx);
  const out = {};
  for (const [k, v] of Object.entries(e)) if (step.keys.includes(k) || (k === 'total_share' && step.id === 'beneficiaries')) out[k] = v;
  return out;
}
const errText = (code) => (code === 'verify' ? t().mustVerify : t().e[code] || code);

// ---- rendering -----------------------------------------------------------------------------------
function chrome() {
  document.documentElement.lang = st.lang;
  document.documentElement.dir = st.lang === 'he' ? 'rtl' : 'ltr';
  document.title = t().title;
  for (const b of document.querySelectorAll('.lang button')) b.setAttribute('aria-pressed', String(b.dataset.lang === st.lang));
  const d = $('#disclaimer'); d.replaceChildren(...t().disclaimer.map((p, i) => (i === 3 ? [h('div', { class: 'rule' }), h('p', { text: p })] : h('p', { text: p }))).flat());
  const prog = $('#progress');
  if (st.step >= 0 && st.step < S.steps.length) {
    prog.hidden = false;
    $('#pstep').textContent = t().stepOf(st.step + 1, S.steps.length);
    $('#ptitle').textContent = S.steps[st.step][st.lang];
    $('#bar').replaceChildren(...S.steps.map((_, i) => h('i', { class: i < st.step ? 'on' : i === st.step ? 'now' : '' })));
  } else prog.hidden = true;
}

let pointerDown = false, renderQueued = false;
document.addEventListener('pointerdown', () => { pointerDown = true; }, true);
document.addEventListener('pointerup', () => { pointerDown = false; if (renderQueued) { renderQueued = false; setTimeout(() => render(), 0); } }, true);
function softRender() { if (pointerDown) renderQueued = true; else render(); }

function render(focusFirstError = false) {
  renderQueued = false;
  chrome();
  const app = $('#app');
  if (st.step === -1) app.replaceChildren(intro());
  else if (st.step === 'done') app.replaceChildren(done());
  else app.replaceChildren(stepView(st.step));
  if (focusFirstError) {
    const bad = app.querySelector('.f.bad input, .f.bad select, .f.bad button, .f.bad textarea');
    if (bad) { bad.focus({ preventScroll: true }); bad.closest('.f').scrollIntoView({ behavior: 'smooth', block: 'center' }); }
  }
}

function intro() {
  const started = Object.keys(st.data).length > 2;
  return h('div', { class: 'step' },
    h('div', { class: 'hero' }, h('p', { class: 'eyebrow', text: t().eyebrow }), h('h1', { text: t().h1 }), h('p', { class: 'lede', text: t().lede })),
    h('div', { class: 'card' },
      h('h2', { text: t().need }),
      h('ul', { class: 'sub' }, ...t().needs.map((n) => h('li', { text: n }))),
      h('div', { class: 'nav' },
        started ? h('button', { class: 'btn btn-ghost', type: 'button', onclick: () => { sessionStorage.removeItem(KEY); st = { lang: st.lang, data: {}, step: -1, idem: newKey(), proofs: {} }; file = null; render(); } }, t().restart) : h('span'),
        h('button', { class: 'btn btn-primary', type: 'button', onclick: () => go(started ? Math.max(0, st.resumeAt || 0) : 0) }, started ? t().resume : t().start))));
}

function done() {
  return h('div', { class: 'card done step' },
    h('div', { class: 'tick', 'aria-hidden': 'true', text: '✓' }),
    h('h1', { text: t().doneTitle }), h('p', { class: 'lede', text: t().doneText }),
    h('div', {}, h('span', { class: 'sub', text: t().receipt + ': ' }), h('span', { class: 'receipt', text: st.receipt || '' })),
    h('p', {}, h('button', { class: 'btn btn-ghost', type: 'button', onclick: () => { sessionStorage.removeItem(KEY); st = { lang: st.lang, data: {}, step: -1, idem: newKey(), proofs: {} }; file = null; render(); } }, t().newForm)));
}

/** Pre-filled values (the client can change them) and the tax ID taken from the ID number. */
function applyDefaults(step) {
  for (const k of step.keys) if (S.defaults && k in S.defaults && st.data[k] === undefined) st.data[k] = S.defaults[k];
  if (step.id === 'personal' && isEmpty(st.data.full_name) && (st.data.first_name || st.data.last_name)) st.data.full_name = [st.data.first_name, st.data.last_name].filter(Boolean).join(' ');
  if (step.id === 'tax' && st.data.tax_1_country === 'IL' && isEmpty(st.data.tax_1_tin) && !isEmpty(st.data.id_number) && !st.tinTouched) st.data.tax_1_tin = st.data.id_number;
  save();
}

function stepView(i) {
  const step = S.steps[i];
  applyDefaults(step);
  const body = h('div', { class: 'grid' });
  const card = h('div', { class: 'card step' + (direction < 0 ? ' back' : '') },
    h('h2', { text: step[st.lang] }), h('p', { class: 'sub', text: t().stepOf(i + 1, S.steps.length) }));
  if (errors._form) card.append(h('div', { class: 'alert alert-err', role: 'alert', text: errors._form }));
  card.append(body);

  if (step.id === 'track') renderTrack(body);
  else if (step.id === 'beneficiaries') renderBeneficiaries(body);
  else if (step.id === 'confirm') renderConfirm(body);
  else for (const k of step.keys) if (visible(k) && k !== 'wa_opt_in') body.append(field(k));
  if (step.id === 'contact') body.append(h('div', { class: 'f full' }, checkbox('wa_opt_in', t().waOptIn)), h('p', { class: 'full sub draftnote', text: t().draftNote }));

  card.append(h('div', { class: 'nav' },
    h('button', { class: 'btn btn-ghost', type: 'button', onclick: () => go(i - 1) }, t().back),
    i === S.steps.length - 1
      ? h('button', { class: 'btn btn-primary', type: 'button', id: 'submit', disabled: busy, onclick: submit }, busy ? [h('span', { class: 'spinner' }), t().sending] : t().submit)
      : h('button', { class: 'btn btn-primary', type: 'button', onclick: () => next(i) }, t().next)));
  return card;
}

function wrap(k, control, { full = false, hint } = {}) {
  const e = errors[k];
  const id = 'f-' + k;
  const hintText = hint ?? t().hint[k];
  return h('div', { class: 'f' + (full ? ' full' : '') + (e ? ' bad' : ''), 'data-key': k },
    h('label', { for: id }, label(k), !isRequired(k) && k !== 'wa_opt_in' ? h('span', { class: 'opt', text: ` · ${t().optional}` }) : null),
    control,
    hintText ? h('div', { class: 'hint', id: id + '-h', text: hintText }) : null,
    e ? h('div', { class: 'err', id: id + '-e', role: 'alert', text: errText(e) }) : null);
}
const set = (k, v) => { st.data[k] = v; if (errors[k]) { delete errors[k]; } save(); };

function input(k, type = 'text', extra = {}) {
  const fmt = S.fields[k].format;
  const ltr = ['email', 'phone', 'iban', 'bic', 'latin_upper', 'digits_text', 'eur', 'percent', 'date'].includes(fmt);
  return h('input', {
    id: 'f-' + k, name: k, type, value: st.data[k] ?? '', class: ltr ? 'ltr' : null, dir: ltr ? 'ltr' : null, autocomplete: extra.autocomplete || 'off',
    inputmode: { digits_text: 'numeric', eur: 'decimal', percent: 'decimal', phone: 'tel', email: 'email' }[fmt] || null,
    'aria-invalid': errors[k] ? 'true' : null, 'aria-describedby': [t().hint[k] ? `f-${k}-h` : '', errors[k] ? `f-${k}-e` : ''].join(' ').trim() || null,
    maxlength: 120, spellcheck: 'false',
    oninput: (ev) => { let v = ev.target.value; if (fmt === 'latin_upper' || fmt === 'iban' || fmt === 'bic') { v = v.toUpperCase(); ev.target.value = v; } set(k, v); },
    onchange: (ev) => { if (fmt === 'phone') { const v = ev.target.value.replace(/[\s\-()]/g, ''); ev.target.value = v; set(k, v); } if (k === 'tax_1_tin') st.tinTouched = true; if (k === 'tax_1_tin' || k === 'tax_2_tin') softRender(); },
  });
}

function select(k, opts, { emptyLabel } = {}) {
  return h('select', { id: 'f-' + k, name: k, 'aria-invalid': errors[k] ? 'true' : null, onchange: (ev) => { set(k, ev.target.value); if (k === 'bank_country' && ev.target.value !== 'IL') { set('bank_choice', ''); } softRender(); } },
    h('option', { value: '', text: emptyLabel || t().choose }),
    ...opts.map(([v, txt]) => h('option', { value: v, selected: st.data[k] === v, text: txt })));
}

function segmented(k, opts) {
  return h('div', { class: 'seg', role: 'radiogroup', id: 'f-' + k, 'aria-label': label(k) },
    ...opts.map(([v, txt]) => h('button', { type: 'button', role: 'radio', 'aria-checked': String(st.data[k] === v), onclick: () => { set(k, v); render(); } }, txt)));
}

function checkbox(k, text) {
  return h('label', { class: 'check' },
    h('input', { type: 'checkbox', id: 'f-' + k, checked: st.data[k] === true, onchange: (ev) => { set(k, ev.target.checked); if (k.startsWith('decl_')) render(); } }),
    h('span', { text }));
}

function field(k) {
  const d = S.fields[k];
  const f = d.format;
  if (k === 'passport_file') return passportField();
  if (k === 'email') return wrap(k, input(k, 'email', { autocomplete: 'email' }), { full: true });
  if (k === 'mobile') return wrap(k, input(k, 'tel', { autocomplete: 'tel' }), { full: true });
  if (k === 'bank_choice') return bankChoiceField();
  if (f === 'date') return wrap(k, input(k, 'date'));
  if (f === 'yesno') return wrap(k, segmented(k, [['yes', t().yes], ['no', t().no]]), { full: true });
  if (f.startsWith('enum:')) {
    const opts = Object.entries(enumOpts(f)).map(([v, o]) => [v, optText(o)]);
    return opts.length <= 4 ? wrap(k, segmented(k, opts), { full: opts.length > 2 }) : wrap(k, select(k, opts));
  }
  if (f === 'country') return wrap(k, select(k, countryList(), { emptyLabel: k === 'tax_2_country' ? t().none : undefined }), { hint: k === 'tax_2_country' ? t().addTax : undefined });
  if (f === 'countries') return countriesField(k);
  if (f === 'process' && k === 'client_notes') return wrap(k, h('textarea', { id: 'f-' + k, maxlength: 1000, oninput: (ev) => set(k, ev.target.value) }, st.data[k] || ''), { full: true });
  const full = ['full_name', 'street', 'occupation', 'birth_place', 'pep_details', 'tax_1_reason', 'tax_2_reason', 'seller'].includes(k);
  return wrap(k, input(k, 'text', { autocomplete: { first_name: 'given-name', last_name: 'family-name', street: 'address-line1', city: 'address-level2', postal_code: 'postal-code' }[k] }), { full });
}

function countriesField(k) {
  const cur = Array.isArray(st.data[k]) ? st.data[k] : [];
  const names = Object.fromEntries(countryList());
  const sel = h('select', { id: 'f-' + k, onchange: (ev) => { const v = ev.target.value; if (v && !cur.includes(v) && cur.length < 6) { set(k, [...cur, v]); render(); } } },
    h('option', { value: '', text: cur.length ? t().addCountry : t().choose }),
    ...countryList().filter(([c]) => !cur.includes(c)).map(([c, n]) => h('option', { value: c, text: n })));
  const chips = h('div', { class: 'chips' }, ...cur.map((c) => h('span', { class: 'chip' }, names[c] || c,
    h('button', { type: 'button', 'aria-label': '×', onclick: () => { set(k, cur.filter((x) => x !== c)); render(); } }, '×'))));
  return wrap(k, h('div', {}, sel, chips), { full: true });
}

function bankChoiceField() {
  const k = 'bank_choice';
  const banks = Object.entries(S.enums.banks_il || {});
  const sel = h('select', { id: 'f-' + k, name: k, 'aria-invalid': errors[k] ? 'true' : null, onchange: (ev) => {
    const v = ev.target.value; set(k, v);
    const b = S.enums.banks_il[v];
    if (b && v !== 'other') {
      set('bank_name', b[st.lang]);
      if (b.code && (isEmpty(st.data.bank_code) || st.bankCodeAuto)) { set('bank_code', b.code); st.bankCodeAuto = true; }
    } else if (v === 'other') { set('bank_name', ''); if (st.bankCodeAuto) { set('bank_code', ''); st.bankCodeAuto = false; } }
    softRender();
  } },
    h('option', { value: '', text: t().choose }),
    ...banks.map(([v, o]) => h('option', { value: v, selected: st.data[k] === v, text: o[st.lang] })));
  return wrap(k, sel, { full: true });
}

function passportField() {
  const k = 'passport_file';
  const pick = h('input', { type: 'file', id: 'f-' + k, accept: 'application/pdf,image/jpeg,image/png', class: 'sr', onchange: (ev) => takeFile(ev.target.files[0]) });
  const zone = h('label', { class: 'file', for: 'f-' + k },
    h('b', { text: file ? `${file.name} · ${(file.size / 1048576).toFixed(1)}MB` : t().fileTitle }), h('small', { text: file ? t().fileReplace : t().fileSub }));
  zone.addEventListener('dragover', (e) => { e.preventDefault(); zone.classList.add('over'); });
  zone.addEventListener('dragleave', () => zone.classList.remove('over'));
  zone.addEventListener('drop', (e) => { e.preventDefault(); zone.classList.remove('over'); takeFile(e.dataTransfer.files[0]); });
  return wrap(k, h('div', {}, pick, zone), { full: true, hint: '' });
}
function takeFile(f) {
  if (!f) return;
  if (f.size > 8 * 1024 * 1024) { errors.passport_file = 'file_too_large'; render(); return; }
  if (!['application/pdf', 'image/jpeg', 'image/png'].includes(f.type)) { errors.passport_file = 'unsupported_file'; render(); return; }
  file = f; delete errors.passport_file; render();
}

function renderTrack(body) {
  const projects = Object.entries(S.enums.projects || {});
  if (projects.length === 1 && !st.data.project) set('project', projects[0][0]);
  body.append(wrap('project', projects.length === 1 ? h('div', { class: 'fixed-value', id: 'f-project', text: optText(projects[0][1]) }) : select('project', projects.map(([v, o]) => [v, optText(o)])), { full: true }));
  const tracks = h('div', { class: 'tracks', role: 'radiogroup', id: 'f-track', 'aria-label': label('track') },
    ...Object.entries(S.enums.track).map(([code, o]) => {
      const [name, sub] = String(o['name_' + st.lang] || '').split(' · ');
      return h('button', { type: 'button', class: 'track', role: 'radio', 'aria-checked': String(st.data.track === code), onclick: () => { set('track', code); render(); } },
        h('span', { class: 'badge', text: code }), h('div', {}, h('b', { text: name }), h('span', { text: sub || '' })));
    }));
  body.append(wrap('track', tracks, { full: true }));
  body.append(wrap('amount', input('amount'), {}));
}

function renderBeneficiaries(body) {
  body.append(field('nominate'));
  if (st.data.nominate !== 'yes') return;
  if (!st.data.beneficiary_count) set('beneficiary_count', '1');
  body.append(wrap('beneficiary_count', segmented('beneficiary_count', [1, 2, 3, 4, 5].map((n) => [String(n), String(n)])), { full: true }));
  const n = beneficiaryCount(st.data);
  for (let i = 1; i <= n; i++) {
    const g = h('div', { class: 'grid' });
    for (const s of ['name', 'id', 'dob', 'relation', 'sex', 'share']) g.append(field(`beneficiary_${i}_${s}`));
    body.append(h('div', { class: 'ben full' }, h('h3', { text: t().ben(i) }), g));
  }
  let total = 0; for (let i = 1; i <= n; i++) total += parseFloat(st.data[`beneficiary_${i}_share`] || '0') || 0;
  total = Math.round(total * 100) / 100;
  body.append(h('div', { class: 'full total' + (Math.abs(total - 100) > 0.001 ? ' bad' : ''), id: 'total', 'aria-live': 'polite' }, t().total(total),
    errors.total_share ? ` · ${errText(errors.total_share)}` : ''));
}

function displayValue(k, v) {
  const d = S.fields[k];
  if (isEmpty(v)) return '';
  if (d.format === 'yesno') return v === 'yes' ? t().yes : t().no;
  if (d.format.startsWith('enum:')) { const o = enumOpts(d.format)[v]; return o ? (k === 'track' ? `${v} · ${o['name_' + st.lang]}` : optText(o)) : v; }
  if (d.format === 'country') return S.countries[v]?.[st.lang] || v;
  if (d.format === 'countries') return v.map((c) => S.countries[c]?.[st.lang] || c).join(', ');
  if (d.format === 'date') { const [y, m, dd] = String(v).split('-'); return `${dd}/${m}/${y}`; }
  if (d.format === 'eur') return '€ ' + Number(v).toLocaleString(st.lang === 'he' ? 'he-IL' : 'en-GB', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  if (d.format === 'percent') return v + '%';
  return String(v);
}

function renderConfirm(body) {
  const rev = h('div', { class: 'review full' });
  S.steps.forEach((s, i) => {
    if (s.id === 'confirm') return;
    const rows = s.keys.filter((k) => visible(k) && S.fields[k] && !S.fields[k].process_only && !isEmpty(st.data[k]));
    if (s.id === 'passport' && file) rows.push('passport_file');
    if (!rows.length) return;
    rev.append(h('section', {},
      h('h3', {}, s[st.lang], h('button', { type: 'button', onclick: () => go(i) }, t().edit)),
      h('dl', {}, ...rows.flatMap((k) => [h('dt', { text: label(k) }), h('dd', { dir: 'auto', text: k === 'passport_file' ? file.name : displayValue(k, st.data[k]) })]))));
  });
  body.append(h('div', { class: 'full' }, h('h3', { text: t().reviewTitle }), h('p', { class: 'sub', text: t().reviewSub })), rev);
  const today = new Date().toLocaleDateString(st.lang === 'he' ? 'he-IL' : 'en-GB', { timeZone: 'Asia/Jerusalem' });
  body.append(h('div', { class: 'full docinfo' }, h('h3', { text: t().docTitle }),
    h('dl', {}, h('dt', { text: t().docProject }), h('dd', { text: displayValue('project', st.data.project) }), h('dt', { text: t().docDate }), h('dd', { text: today })),
    h('p', { class: 'sub', text: t().docSign })));
  body.append(h('div', { class: 'full' }, h('h3', { text: t().declTitle })));
  for (const k of ['decl_accuracy', 'decl_understanding', 'decl_privacy', 'decl_esign'])
    body.append(h('div', { class: 'f full' + (errors[k] ? ' bad' : ''), 'data-key': k }, checkbox(k, t().decl[k]), errors[k] ? h('div', { class: 'err', role: 'alert', text: errText(errors[k]) }) : null));
}

// ---- navigation ----------------------------------------------------------------------------------
function go(i) {
  direction = (typeof st.step === 'number' && i < st.step) ? -1 : 1;
  errors = {};
  st.step = i < 0 ? -1 : i;
  if (st.step >= 0) st.resumeAt = Math.max(st.resumeAt || 0, st.step);
  if (st.step === 0 && direction > 0) track('harmony_form_start');
  if (st.step >= 0) track('harmony_step_view', { step_number: st.step + 1, step_id: S.steps[st.step].id });
  save(); render();
  window.scrollTo({ top: 0, behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
}
async function next(i) {
  errors = stepErrors(i);
  if (Object.keys(errors).length) { render(true); return; }
  track('harmony_step_complete', { step_number: i + 1, step_id: S.steps[i].id });
  const p = saveDraft(i + 1);
  if (!st.draft) await p;          // the first save creates the draft (and runs the bot check)
  go(i + 1);
}

/** Save what was entered so far. Failures never block the client: the final submit sends everything again. */
let draftChain = Promise.resolve();
function saveDraft(stepNo) {
  draftChain = draftChain.then(async () => {
    const body = { data: cleanData(), step: stepNo, lang: st.lang };
    try {
      if (!st.draft) {
        body.captcha = await captcha('harmony_start');
        const r = await fetch(API + '/drafts', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), credentials: 'omit' });
        const j = await r.json().catch(() => ({}));
        if (r.ok && j.token) { st.draft = j.token; save(); }
      } else {
        const r = await fetch(API + '/drafts/' + encodeURIComponent(st.draft), { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), credentials: 'omit' });
        if (r.status === 404) { st.draft = null; save(); }
      }
    } catch { /* offline: the next step or the submit will send it */ }
  });
  return draftChain;
}

// ---- bot protection (Google reCAPTCHA v3, same key as the website) and analytics (no personal data) ----
let rcReady = null;
function loadCaptcha() {
  if (!S.recaptcha_site_key) return Promise.resolve(false);
  if (!rcReady) rcReady = new Promise((res) => {
    const sc = document.createElement('script');
    sc.src = 'https://www.google.com/recaptcha/api.js?render=' + encodeURIComponent(S.recaptcha_site_key);
    sc.async = true; sc.onload = () => window.grecaptcha.ready(() => res(true)); sc.onerror = () => res(false);
    document.head.append(sc);
  });
  return rcReady;
}
async function captcha(action) {
  if (!(await loadCaptcha())) return '';
  try { return await window.grecaptcha.execute(S.recaptcha_site_key, { action }); } catch { return ''; }
}
function consentStats() { return /(?:^|;\s*)cmplz_statistics=allow/.test(document.cookie); }   // the website's cookie banner (Complianz)
function initAnalytics() {
  const id = S.analytics && S.analytics.google_tag_id;
  if (!id) return;
  window.dataLayer = window.dataLayer || [];
  window.gtag = function () { window.dataLayer.push(arguments); };
  const granted = consentStats() ? 'granted' : 'denied';
  window.gtag('consent', 'default', { analytics_storage: granted, ad_storage: 'denied', ad_user_data: 'denied', ad_personalization: 'denied' });
  window.gtag('js', new Date());
  window.gtag('config', id, { page_title: 'HARMONY form', send_page_view: true });
  const sc = document.createElement('script'); sc.async = true; sc.src = 'https://www.googletagmanager.com/gtag/js?id=' + encodeURIComponent(id);
  document.head.append(sc);
}
function track(name, params = {}) { try { if (window.gtag) window.gtag('event', name, { ...params, form_language: st.lang }); } catch { /* ignore */ } }

async function api(path, body) {
  try {
    const r = await fetch(API + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), credentials: 'omit' });
    return { ok: r.ok, status: r.status, body: await r.json().catch(() => ({})) };
  } catch { return { ok: false, status: 0, body: {} }; }
}

async function submit() {
  if (busy) return;
  // every step must pass before sending
  for (let i = 0; i < S.steps.length; i++) {
    const e = stepErrors(i);
    if (Object.keys(e).length) { if (i !== st.step) go(i); errors = e; render(true); return; }
  }
  busy = true; render();
  const payload = { ...cleanData(), client_language: st.lang };
  const fd = new FormData();
  fd.append('payload', JSON.stringify(payload));
  if (file) fd.append('passport', file, file.name);   // optional
  fd.append('captcha', await captcha('harmony_submit'));
  if (st.draft) fd.append('draft', st.draft);
  let r, body = {};
  try { r = await fetch(API + '/applications', { method: 'POST', body: fd, headers: { 'idempotency-key': st.idem }, credentials: 'omit' }); body = await r.json().catch(() => ({})); } catch { r = null; }
  busy = false;
  if (r && r.ok) {
    const lang = st.lang;
    sessionStorage.removeItem(KEY); file = null;
    st = { lang, data: {}, step: 'done', idem: newKey(), proofs: {}, receipt: body.receipt };
    track('harmony_submit');
    render(); window.scrollTo({ top: 0 });
    return;
  }
  if (r && r.status === 422 && body.errors) {
    const first = S.steps.findIndex((s) => Object.keys(body.errors).some((k) => s.keys.includes(k) || (k === 'total_share' && s.id === 'beneficiaries')));
    if (first >= 0) { go(first); errors = body.errors; render(true); return; }
  }
  errors = { _form: r && r.status === 429 ? t().errRate : (r && body.error && t().e[body.error]) || t().errGeneric };
  render();
}
/** Only values of fields that apply are sent; conditional fields that do not apply are dropped. */
function cleanData() {
  const out = {};
  for (const [k, v] of Object.entries(st.data)) {
    if (!S.fields[k] || isEmpty(v)) continue;
    if (k !== 'tax_2_country' && k !== 'bank_name' && !visible(k) && k !== 'wa_opt_in' && !k.startsWith('decl_')) continue;
    out[k] = v;
  }
  if (out.nominate !== 'yes') { for (const k of Object.keys(out)) if (k.startsWith('beneficiary_')) delete out[k]; }
  return out;
}

// ---- boot ----------------------------------------------------------------------------------------
for (const b of document.querySelectorAll('.lang button')) b.addEventListener('click', () => { st.lang = b.dataset.lang; save(); render(); });
(async () => {
  try {
    const r = await fetch(API + '/form-schema', { credentials: 'omit' });
    S = await r.json();
  } catch {
    $('#app').textContent = 'The form is temporarily unavailable. / הטופס אינו זמין כרגע.';
    return;
  }
  if (S.staging) {   // staging only: every message is mocked; warn testers not to enter real data
    const b = document.createElement('div'); b.className = 'staging-banner'; b.setAttribute('role', 'note');
    b.textContent = 'סביבת בדיקות · אין להזין פרטים אמיתיים  —  Staging · do not enter real data';
    document.body.prepend(b);
  }
  initAnalytics();
  loadCaptcha();
  if (st.step === 'done') st.step = -1;
  if (typeof st.step === 'number' && st.step > 0) st.step = -1;   // after a reload start from the welcome screen (file must be re-attached)
  render();
})();
