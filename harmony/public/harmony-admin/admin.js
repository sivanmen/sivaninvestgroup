// HARMONY admin. Data only via the authenticated API (HttpOnly session cookie + CSRF header + TOTP).
// Nothing is cached in browser storage except the CSRF token for this tab (sessionStorage).
const API = '/harmony-api/admin';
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
let csrf = sessionStorage.getItem('h-csrf') || '';
let me = null, schema = null;

const STATUS = {
  submitted: ['התקבלה', 'info'], review: ['בבדיקה', 'warn'], approved: ['אושרה להפקה', 'info'], preparing: ['בהכנה', 'info'],
  awaiting_signature: ['ממתינה לחתימה', 'info'], partial: ['חתימה חלקית', 'warn'], signed_verified: ['נחתמה ואומתה', 'ok'], archived: ['הושלמה ונשמרה', 'ok'],
  failed: ['נכשלה', 'bad'], declined: ['הלקוח סירב', 'bad'], expired: ['פג תוקף', 'bad'], revoked: ['בוטלה', 'bad'],
};
const JOB = { review_mail: 'מייל בדיקה פנימי', client_receipt: 'אישור קבלה ללקוח', render_and_issue: 'הפקה ושליחה לספק', invite_email: 'הזמנה במייל', invite_whatsapp: 'הזמנה ב־WhatsApp',
  verify_and_archive: 'אימות ושמירה', signed_admin_mail: 'מייל חתום לסיוון', client_thanks: 'מייל תודה ללקוח', reconcile: 'התאמה תקופתית' };
const JOBST = { pending: ['ממתין', 'info'], running: ['רץ', 'info'], done: ['בוצע', 'ok'], blocked: ['חסום', 'warn'], unknown: ['תוצאה לא ידועה', 'warn'], dead: ['נכשל סופית', 'bad'], cancelled: ['בוטל', ''], failed: ['נכשל', 'bad'] };
const BLOCKER = {
  field: 'שדה חסר או שגוי', email_unverified: 'המייל של הלקוח לא אומת', phone_unverified: 'הנייד של הלקוח לא אומת', passport_missing: 'חסר צילום דרכון',
  officer_role_not_approved: 'תפקיד מורשה החתימה טרם אושר בהגדרות', signing_assets_demo: 'החותמת והחתימה האמיתיות לא הועלו (קבצי דמו)',
  declaration_change_needs_client_reconfirm: 'שינוי בהצהרות מחייב אישור מחדש של הלקוח', en_spelling_unapproved: 'איות באנגלית טרם אושר', manual_review: 'נדרשת בדיקה ידנית', field_overflow: 'טקסט חורג מהשדה במסמך',
};
const ERR = { version_conflict: 'הבקשה עודכנה במקביל. רעננו את הדף.', revoke_required: 'הבקשה כבר הופקה לחתימה. יש לבטל את הגרסה לפני עריכה.', reason_required: 'יש לציין סיבה לשינוי (3 תווים לפחות).',
  preview_outdated: 'התצוגה המקדימה אינה עדכנית. הפיקו תצוגה מחדש.', not_ready: 'יש חסמים שמונעים הפקה.', already_issued: 'כבר קיימת גרסה פעילה לחתימה.', not_authorised_to_issue: 'אין לך הרשאה להפיק לחתימה.',
  signed_is_final: 'מסמך חתום אינו ניתן לעריכה.', nothing_to_revoke: 'אין גרסה פעילה לביטול.', race_manual_review: 'הלקוח השלים חתימה במקביל לביטול. הבקשה סומנה לבדיקה ידנית.',
  provider_cancel_failed: 'ביטול אצל ספק החתימה נכשל. לא בוצע שינוי.', no_open_envelope: 'אין מעטפה פתוחה לשליחה חוזרת.', not_retryable: 'המשימה אינה ניתנת לניסיון חוזר.',
  csrf: 'פג תוקף האבטחה של הדף. התחברו מחדש.', read_only: 'הרשאת צפייה בלבד.', render_preview_first: 'יש להפיק תצוגה מקדימה תחילה.', validation: 'יש שדות לא תקינים.',
  owner_only: 'הפעולה מותרת לבעלים בלבד.', bad_code: 'קוד האימות שגוי.', already_cancelled: 'ההרשמה כבר בוטלה.', confirm_mismatch: 'האסמכתה שהוקלדה אינה תואמת. לא נמחק דבר.' };

function toast(msg) { const t = $('#toast'); t.textContent = msg; t.hidden = false; clearTimeout(toast.tm); toast.tm = setTimeout(() => (t.hidden = true), 3500); }
async function api(method, path, body, headers = {}) {
  const r = await fetch(API + path, { method, credentials: 'same-origin', headers: { ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...(method !== 'GET' ? { 'x-csrf': csrf } : {}), ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
  const j = await r.json().catch(() => ({}));
  if (r.status === 401 && !path.startsWith('/login') && !path.startsWith('/mfa')) { me = null; location.hash = '#/login'; }
  return { ok: r.ok, status: r.status, body: j, etag: r.headers.get('etag') };
}
const pill = (map, k) => { const [t, c] = map[k] || [k, '']; return h('span', { class: 'pill ' + c, text: t }); };
const fmtDate = (s) => (s ? new Date(s).toLocaleString('he-IL', { timeZone: 'Asia/Jerusalem', dateStyle: 'short', timeStyle: 'short' }) : '');
const eur = (v) => (v ? '€ ' + Number(v).toLocaleString('he-IL', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : '');
const uuid = () => (crypto.randomUUID ? crypto.randomUUID() : Date.now() + '-' + Math.random().toString(36).slice(2)).replace(/[^A-Za-z0-9_-]/g, '');
Object.assign(ERR, { bad_code: 'קוד האימות שגוי או שפג תוקפו. הזינו את הקוד העדכני מהאפליקציה.', owner_only: 'רק מנהל עם הרשאת הפקה יכול לשנות חיבורים.', connection_format: 'הערך שהוזן אינו בפורמט הצפוי לשירות הזה.',
  bad_value: 'ערך לא תקין.', mock_not_allowed_in_production: 'בסביבת ייצור אסור להשתמש בספק דמו.', unsupported_file: 'יש להעלות קובץ PNG, JPG או WebP.', image_unreadable: 'לא הצלחנו לקרוא את התמונה.', file_too_large: 'הקובץ גדול מדי (עד 6MB).', rate_limited: 'יותר מדי ניסיונות. נסו שוב בעוד כמה דקות.' });
const errMsg = (b) => ERR[b?.error] || b?.error || 'שגיאה';

// ---- routing ------------------------------------------------------------------------------------
window.addEventListener('hashchange', route);
async function route() {
  const hash = location.hash || '#/';
  if (hash.startsWith('#/login')) return loginView();
  if (!me) {
    const r = await api('GET', '/me');
    if (!r.ok) { location.hash = '#/login'; return; }
    me = r.body;
  }
  if (!schema) schema = (await api('GET', '/schema')).body;
  if (me.staging && !document.querySelector('.staging-banner')) {   // staging only: mock adapters
    const b = document.createElement('div'); b.className = 'staging-banner'; b.setAttribute('role', 'note');
    b.textContent = 'סביבת בדיקות · מיילים נשלחים בפועל רק לכתובות המורשות (סיוון / support), כל השאר והחתימה הם דמו · אין להזין פרטים אמיתיים';
    document.body.prepend(b);
  }
  whoBar();
  const m = /^#\/applications\/([0-9a-f-]{36})(?:\/documents\/([0-9a-f-]{36}))?/.exec(hash);
  if (m && m[2]) { location.href = `${API}/applications/${m[1]}/documents/${m[2]}`; return; }
  if (m) return detailView(m[1]);
  const dm = /^#\/drafts\/([0-9a-f-]{36})/.exec(hash);
  if (dm) return draftView(dm[1]);
  if (hash.startsWith('#/connections')) return connectionsView();
  return listView();
}
function whoBar() {
  $('#who').replaceChildren(...(me ? [h('span', { text: `${me.name || me.email} · ${me.role === 'issuer' ? 'מאשר/ת' : me.role === 'editor' ? 'עורך/ת' : 'צפייה'}` }),
    me.can_issue ? h('a', { href: '#/connections', text: 'חיבורים והגדרות' }) : null,
    h('button', { type: 'button', onclick: async () => { await api('POST', '/logout', {}); me = null; sessionStorage.removeItem('h-csrf'); location.hash = '#/login'; } }, 'יציאה')] : []));
}

// ---- login --------------------------------------------------------------------------------------
function loginView(step = 'pw', error = '') {
  whoBar();
  const err = error ? h('div', { class: 'alert alert-err', role: 'alert', text: error }) : null;
  if (step === 'pw') {
    const email = h('input', { type: 'email', id: 'em', autocomplete: 'username', class: 'ltr', dir: 'ltr' });
    const pw = h('input', { type: 'password', id: 'pw', autocomplete: 'current-password', class: 'ltr', dir: 'ltr' });
    const go = async () => {
      const r = await api('POST', '/login', { email: email.value.trim(), password: pw.value });
      if (!r.ok) return loginView('pw', r.status === 429 ? 'יותר מדי ניסיונות. נסו שוב מאוחר יותר.' : 'פרטי ההתחברות שגויים.');
      csrf = r.body.csrf; sessionStorage.setItem('h-csrf', csrf);
      if (r.body.mfa_required === false) { me = r.body.user; location.hash = '#/'; return route(); }
      loginView('mfa');
    };
    pw.addEventListener('keydown', (e) => e.key === 'Enter' && go());
    $('#app').replaceChildren(h('div', { class: 'card login step' }, h('h1', { text: 'כניסה לניהול' }), h('p', { class: 'sub', text: 'גישה מורשית בלבד. כל פעולה נרשמת ביומן.' }), err,
      h('div', { class: 'f' }, h('label', { for: 'em', text: 'מייל' }), email), h('div', { class: 'f' }, h('label', { for: 'pw', text: 'סיסמה' }), pw),
      h('button', { class: 'btn btn-primary', type: 'button', onclick: go }, 'המשך')));
    email.focus();
  } else {
    const code = h('input', { type: 'text', id: 'otp', inputmode: 'numeric', autocomplete: 'one-time-code', maxlength: 6, class: 'ltr', dir: 'ltr' });
    const go = async () => {
      const r = await api('POST', '/mfa', { code: code.value.trim() });
      if (!r.ok) return loginView('mfa', 'הקוד שגוי או שפג תוקפו.');
      me = r.body.user; location.hash = '#/'; route();
    };
    code.addEventListener('keydown', (e) => e.key === 'Enter' && go());
    $('#app').replaceChildren(h('div', { class: 'card login step' }, h('h1', { text: 'אימות דו־שלבי' }), h('p', { class: 'sub', text: 'הזינו את הקוד מאפליקציית האימות.' }), err,
      h('div', { class: 'f' }, h('label', { for: 'otp', text: 'קוד בן 6 ספרות' }), code), h('button', { class: 'btn btn-primary', type: 'button', onclick: go }, 'כניסה')));
    code.focus();
  }
}

// ---- list ---------------------------------------------------------------------------------------
async function listView() {
  const [r, dr] = await Promise.all([api('GET', '/applications'), api('GET', '/drafts')]);
  if (!r.ok) return;
  const { items, alerts } = r.body;
  const drafts = dr.ok ? dr.body.items : [];
  const rows = items.map((a) => h('tr', { class: 'click', tabindex: '0', onclick: () => (location.hash = `#/applications/${a.id}`), onkeydown: (e) => e.key === 'Enter' && (location.hash = `#/applications/${a.id}`) },
    h('td', {}, h('b', { dir: 'auto', text: a.name || '—' }), h('div', { class: 'muted small mono', text: a.id.slice(0, 8).toUpperCase() })),
    h('td', { text: a.track }), h('td', { text: eur(a.amount) }), h('td', { text: a.lang === 'he' ? 'עברית' : 'English' }),
    h('td', {}, pill(STATUS, a.status), a.manual_review ? h('span', { class: 'pill bad', text: ' בדיקה ידנית' }) : null),
    h('td', { class: 'muted', text: fmtDate(a.submitted_at) }), h('td', { class: 'muted', text: fmtDate(a.updated_at) })));
  $('#app').replaceChildren(h('div', { class: 'step' },
    h('div', { class: 'row' }, h('h1', { text: 'בקשות הצטרפות' }), h('span', { class: 'spacer' }), h('span', { class: 'muted', text: `${items.length} בקשות` })),
    alerts.dead_or_unknown_jobs ? h('div', { class: 'alert alert-err', text: `${alerts.dead_or_unknown_jobs} משימות שליחה נכשלו או שתוצאתן לא ידועה. בדקו בכרטיס הבקשה.` }) : null,
    h('div', { class: 'card' }, items.length ? h('table', {}, h('thead', {}, h('tr', {}, ...['שם', 'מסלול', 'סכום', 'שפה', 'סטטוס', 'הוגשה', 'עודכנה'].map((t) => h('th', { text: t })))), h('tbody', {}, rows))
      : h('p', { class: 'muted', text: 'אין עדיין בקשות.' })),
    h('div', { class: 'row mt-section' }, h('h2', { text: 'טפסים שהתחילו ולא נשלחו' }), h('span', { class: 'spacer' }), h('span', { class: 'muted', text: `${drafts.length} טפסים` })),
    h('p', { class: 'muted small', text: 'הפרטים נשמרים בכל מעבר שלב, גם אם הלקוח לא סיים. טופס שנשלח עובר לרשימת הבקשות למעלה. טיוטה שלא עודכנה 60 יום נמחקת.' }),
    h('div', { class: 'card' }, drafts.length ? h('table', {}, h('thead', {}, h('tr', {}, ...['שם', 'נייד', 'מייל', 'הגיע עד שלב', 'פרויקט / סכום', 'התחיל', 'עודכן'].map((t) => h('th', { text: t })))),
      h('tbody', {}, ...drafts.map((d) => h('tr', { class: 'click', tabindex: '0', onclick: () => (location.hash = `#/drafts/${d.id}`), onkeydown: (e) => e.key === 'Enter' && (location.hash = `#/drafts/${d.id}`) },
        h('td', {}, h('b', { dir: 'auto', text: d.name || '—' })), h('td', { class: 'mono', dir: 'ltr', text: d.mobile }), h('td', { class: 'mono', dir: 'ltr', text: d.email }),
        h('td', {}, h('span', { class: 'pill info', text: `${d.last_step}/${d.steps_total}` }), ' ', stepTitle(d.last_step_id)),
        h('td', { text: [d.track, eur(d.amount)].filter(Boolean).join(' · ') }), h('td', { class: 'muted', text: fmtDate(d.created_at) }), h('td', { class: 'muted', text: fmtDate(d.updated_at) })))))
      : h('p', { class: 'muted', text: 'אין טפסים פתוחים.' }))));
}
const stepTitle = (id) => (schema.steps.find((s) => s.id === id) || {}).he || '';
function showVal(k, v) {
  const f = schema.fields[k]; if (!f || v === undefined || v === null || v === '') return '—';
  if (Array.isArray(v)) return v.map((c) => schema.countries[c]?.he || c).join(', ');
  if (typeof v === 'boolean') return v ? 'כן' : 'לא';
  if (f.format === 'yesno') return v === 'yes' ? 'כן' : v === 'no' ? 'לא' : v;
  if (f.format.startsWith('enum:')) { const o = (schema.enums[f.format.slice(5)] || {})[v]; return o ? (o.he || o.name_he || v) : v; }
  if (f.format === 'country') return schema.countries[v]?.he || v;
  if (f.format === 'eur') return eur(v);
  return String(v);
}

// ---- draft (form started, not submitted) -------------------------------------------------------
async function draftView(id) {
  const r = await api('GET', `/drafts/${id}`);
  if (!r.ok) { toast(errMsg(r.body)); location.hash = '#/'; return; }
  const d = r.body, v = d.data;
  const name = [v.first_name, v.last_name].filter(Boolean).join(' ') || v.full_name || '—';
  const cards = schema.steps.map((s, i) => {
    const keys = s.keys.filter((k) => schema.fields[k] && v[k] !== undefined && v[k] !== '' && !(Array.isArray(v[k]) && !v[k].length));
    return h('div', { class: 'card group' }, h('h3', {}, `${i + 1}. ${s.he} `, i < d.last_step ? h('span', { class: 'pill ok', text: 'הושלם' }) : h('span', { class: 'pill', text: 'לא הגיע' })),
      keys.length ? h('div', { class: 'fields' }, ...keys.map((k) => h('div', { class: 'fld' }, h('label', { text: labelOf(k) }), h('div', { class: 'val', dir: 'auto', text: showVal(k, v[k]) }))))
        : h('p', { class: 'muted small', text: 'אין נתונים בשלב זה.' }));
  });
  $('#app').replaceChildren(h('div', { class: 'step' },
    h('p', {}, h('a', { href: '#/', text: '→ כל הבקשות' })),
    h('div', { class: 'row' }, h('h1', { dir: 'auto', text: name }), h('span', { class: 'pill warn', text: d.status === 'open' ? 'טופס לא הושלם' : d.status === 'submitted' ? 'נשלח' : 'נמחק' })),
    h('p', { class: 'muted', text: `הגיע עד שלב ${d.last_step} מתוך ${d.steps_total} (${stepTitle(d.last_step_id)}) · התחיל ${fmtDate(d.created_at)} · עודכן ${fmtDate(d.updated_at)}${d.captcha_score != null ? ` · ציון reCAPTCHA ${d.captcha_score}` : ''}` }),
    h('div', { class: 'row' },
      v.mobile ? h('a', { class: 'btn btn-ghost', href: `tel:${v.mobile}`, text: 'התקשרות' }) : null,
      v.mobile ? h('a', { class: 'btn btn-ghost', href: `https://wa.me/${String(v.mobile).replace(/\D/g, '')}`, target: '_blank', rel: 'noopener', text: 'WhatsApp' }) : null,
      v.email ? h('a', { class: 'btn btn-ghost', href: `mailto:${v.email}`, text: 'מייל' }) : null,
      h('span', { class: 'spacer' }),
      d.status === 'open' && me.role !== 'viewer' ? h('button', { class: 'btn btn-ghost', type: 'button', onclick: async () => {
        if (!confirm('למחוק את הטיוטה ואת כל הפרטים שבה?')) return;
        const x = await api('POST', `/drafts/${id}/discard`, {}); toast(x.ok ? 'הטיוטה נמחקה' : errMsg(x.body)); location.hash = '#/';
      } }, 'מחיקת טיוטה') : null),
    ...cards));
}

// ---- connections & settings (owner only; every change needs a fresh authenticator code) ----------
// Secret values are write-only: the server never returns them, the page only shows "set / missing".
const CONN_HELP = {
  RESEND_API_KEY: 'שליחת מיילים דרך Resend (הדומיין sivaninvestgroup.com כבר מאומת שם). מפתח מתחיל ב־re_. מומלץ מפתח עם הרשאת Full access כדי שהבדיקה תוכל לאמת את הדומיין.',
  POWERDOC_API_KEY: 'מפתח ה־API מ־PowerDoc (הגדרות ← API).',
  POWERDOC_ACCOUNT_TOKEN: 'ה־AccountToken של החשבון ב־PowerDoc. בלעדיו PowerDoc מחזירה 401 גם עם מפתח תקין.',
  WA_ACCESS_TOKEN: 'טוקן קבוע (System User) של WhatsApp Cloud API מ־Meta Business.',
  WA_PHONE_NUMBER_ID: 'מזהה מספר השולח ב־Meta (Phone number ID, ספרות בלבד). זה אינו מספר הטלפון עצמו.',
  RECAPTCHA_SECRET: 'המפתח הסודי של reCAPTCHA v3 שתואם למפתח האתר של האתר.',
};
async function connectionsView() {
  const r = await api('GET', '/connections');
  if (!r.ok) { toast(errMsg(r.body)); location.hash = '#/'; return; }
  const c = r.body, st = c.settings;
  const totp = h('input', { type: 'text', inputmode: 'numeric', autocomplete: 'one-time-code', maxlength: '6', pattern: '[0-9]{6}', placeholder: '000000', class: 'mono totp-input', 'aria-label': 'קוד מאפליקציית האימות' });
  const needCode = () => { if (me && me.mfa_required === false) return ''; const v = totp.value.trim(); if (!/^\d{6}$/.test(v)) { toast('הזינו קוד בן 6 ספרות מאפליקציית האימות'); totp.focus(); return null; } return v; };
  const after = (x, okMsg) => { if (x.ok) { toast(okMsg); totp.value = ''; connectionsView(); } else toast(errMsg(x.body)); };
  const setSecretRow = (s) => {
    const inp = h('input', { type: 'password', autocomplete: 'off', spellcheck: 'false', dir: 'ltr', class: 'grow', placeholder: s.set ? '•••••••• (מוגדר, הזינו ערך חדש להחלפה)' : 'הדביקו כאן' });
    return h('div', { class: 'fld' }, h('label', {}, s.label, ' ', s.set ? h('span', { class: 'pill ok', text: s.source === 'admin' ? 'מוגדר (מהממשק)' : 'מוגדר (בשרת)' }) : h('span', { class: 'pill bad', text: 'חסר' })),
      h('div', { class: 'muted small', text: CONN_HELP[s.name] || '' }),
      h('div', { class: 'row' }, inp,
        h('button', { class: 'btn', type: 'button', onclick: async () => { const code = needCode(); if (code === null) return; if (!inp.value.trim()) { toast('הזינו ערך'); return; }
          after(await api('PUT', '/connections/secret', { name: s.name, value: inp.value.trim(), totp: code }), 'נשמר בהצפנה בשרת'); inp.value = ''; } }, 'שמירה'),
        s.source === 'admin' ? h('button', { class: 'btn btn-ghost', type: 'button', onclick: async () => { const code = needCode(); if (code === null) return; if (!confirm('למחוק את הערך?')) return;
          after(await api('PUT', '/connections/secret', { name: s.name, value: '', totp: code }), 'נמחק'); } }, 'מחיקה') : null));
  };
  const sel = (name, value, opts, onSave) => {
    const el = h('select', { class: 'grow' }, ...opts.map(([v, t]) => h('option', { value: v, ...(v === value ? { selected: true } : {}) }, t)));
    return h('div', { class: 'row' }, el, h('button', { class: 'btn', type: 'button', onclick: async () => { const code = needCode(); if (code === null) return; after(await api('PUT', '/connections/setting', { name, value: onSave ? onSave(el.value) : el.value, totp: code }), 'ההגדרה נשמרה'); } }, 'שמירה'));
  };
  const testBtn = (name, label) => { const out = h('div', { class: 'small', role: 'status' });
    return h('div', {}, h('button', { class: 'btn btn-ghost', type: 'button', onclick: async () => { out.textContent = 'בודק…'; const x = await api('POST', '/connections/test', { name });
      out.replaceChildren(x.ok ? h('span', { class: 'pill ' + (x.body.ok ? 'ok' : 'bad'), text: x.body.ok ? 'תקין' : 'לא תקין' }) : '', ' ', x.ok ? x.body.detail : errMsg(x.body));
      if (x.ok && x.body.forms?.length) out.append(h('ul', { class: 'small' }, ...x.body.forms.map((f) => h('li', { dir: 'ltr', text: `${f.id} · ${f.name || ''}` })))); } }, label), out); };
  const byName = Object.fromEntries(c.secrets.map((s) => [s.name, s]));
  const pd = st.powerdoc;
  const pdIds = (() => {
    const a = h('input', { dir: 'ltr', class: 'mono', value: pd.area_template_id || '', placeholder: 'area_template_id' });
    const f = h('input', { dir: 'ltr', class: 'mono', value: pd.eot_signed_form_id || '', placeholder: 'eot_signed_form_id' });
    return h('div', { class: 'fields' },
      h('div', { class: 'fld' }, h('label', { text: 'מזהה תבנית אזורי החתימה (area_template_id, לא חובה)' }), a, h('div', { class: 'muted small', text: 'לא חובה. בלי תבנית, מיקומי 14 אזורי החתימה מחושבים אוטומטית מתוך ה־PDF שהמערכת מפיקה (נבדק מול PowerDoc). מלאו רק אם בניתם תבנית ידנית ב־PowerDoc.' })),
      h('div', { class: 'fld' }, h('label', { text: 'מזהה טופס EOT (eot_signed_form_id, לא חובה)' }), f),
      h('div', {}, h('button', { class: 'btn', type: 'button', onclick: async () => { const code = needCode(); if (code === null) return;
        after(await api('PUT', '/connections/setting', { name: 'powerdoc', value: { area_template_id: a.value.trim(), eot_signed_form_id: f.value.trim() }, totp: code }), 'נשמר'); } }, 'שמירת מזהים')));
  })();
  const assetCard = (kind, title) => {
    const file = h('input', { type: 'file', accept: 'image/png,image/jpeg,image/webp' });
    const img = c.assets[kind] ? h('img', { alt: title, class: 'asset-preview' }) : h('p', { class: 'muted small', text: 'לא הועלה קובץ.' });
    if (c.assets[kind]) fetch(`${API}/assets/${kind}`, { credentials: 'same-origin' }).then((x) => (x.ok ? x.blob() : null)).then((b) => { if (b) img.src = URL.createObjectURL(b); });
    return h('div', { class: 'fld' }, h('label', { text: title }), img, h('div', { class: 'row' }, file, h('button', { class: 'btn', type: 'button', onclick: async () => {
      const code = needCode(); if (code === null) return; if (!file.files[0]) { toast('בחרו קובץ'); return; }
      const fd = new FormData(); fd.append('totp', code); fd.append('file', file.files[0]);
      const x = await fetch(`${API}/assets/${kind}`, { method: 'POST', credentials: 'same-origin', headers: { 'x-csrf': csrf }, body: fd });
      const j = await x.json().catch(() => ({})); after({ ok: x.ok, body: j }, j.registered ? 'הועלה. החותמת והחתימה נרשמו כקבצים האמיתיים.' : 'הועלה.'); } }, 'העלאה')));
  };
  const missing = [];
  if (st.mail_provider === 'mock') missing.push('שליחת מיילים במצב דמו: שום מייל לא יוצא.');
  if (st.mail_provider === 'resend' && !byName.RESEND_API_KEY.set) missing.push('נבחר Resend אבל אין מפתח.');
  if (st.mail_provider === 'sendmail') missing.push('שליחה מהשרת (sendmail): Gmail דוחה את המיילים עד שיוגדרו רשומות SPF ו־DKIM לדומיין ב־Cloudflare. מפתח Resend פותר זאת מיד.');
  if (!byName.POWERDOC_API_KEY.set || !byName.POWERDOC_ACCOUNT_TOKEN.set) missing.push('PowerDoc לא מחובר: חסר API Key ו/או AccountToken.');
  if (st.signature_provider === 'mock') missing.push('ספק החתימה במצב דמו: החתימה מתבצעת בדף בדיקה פנימי ואינה חתימה מול PowerDoc.');
  if (!byName.WA_ACCESS_TOKEN.set || !byName.WA_PHONE_NUMBER_ID.set) missing.push('WhatsApp לא מחובר (PowerDoc אינה שולחת ב־WhatsApp, לכן נדרש חיבור WhatsApp משלנו).');
  if (!byName.RECAPTCHA_SECRET.set) missing.push('reCAPTCHA: חסר המפתח הסודי, ולכן הבדיקה בצד השרת כבויה.');
  if (!c.assets.real) missing.push('החותמת והחתימה האמיתיות לא הועלו. עד אז מוצגים קבצי דמו ואי אפשר להפיק לחתימה בייצור.');

  $('#app').replaceChildren(h('div', { class: 'step conn' },
    h('p', {}, h('a', { href: '#/', text: '→ כל הבקשות' })),
    h('h1', { text: 'חיבורים והגדרות' }),
    h('p', { class: 'muted', text: 'מפתחות נשמרים מוצפנים בשרת, מחוץ לתיקייה הציבורית. הדף לעולם לא מציג אותם בחזרה.' + (me && me.mfa_required === false ? ' כל שינוי נרשם ביומן.' : ' כל שינוי דורש קוד עדכני מאפליקציית האימות.') }),
    me && me.mfa_required === false ? null : h('div', { class: 'card sticky-code' }, h('div', { class: 'row' }, h('b', { text: 'קוד אימות לשינוי:' }), totp, h('span', { class: 'muted small', text: 'הקוד מתחלף כל 30 שניות. הזינו אותו רגע לפני השמירה.' }))),
    missing.length ? h('div', { class: 'alert alert-err' }, h('b', { text: 'מה עדיין חסר:' }), h('ul', {}, ...missing.map((m) => h('li', { text: m })))) : h('div', { class: 'alert', text: 'כל החיבורים מוגדרים.' }),
    st.live_allowlist ? h('p', { class: 'muted small', text: `סביבת בדיקות: מיילים יוצאים בפועל רק אל ${st.live_allowlist.join(', ')}. כל נמען אחר נרשם כדמו.` }) : null,

    h('div', { class: 'card group' }, h('h3', { text: 'שליחת מיילים' }),
      h('div', { class: 'fld' }, h('label', { text: 'ספק שליחה' }), sel('mail_provider', st.mail_provider, [['mock', 'דמו (לא נשלח)'], ['sendmail', 'מהשרת (sendmail)'], ['resend', 'Resend (מומלץ)']])),
      setSecretRow(byName.RESEND_API_KEY), testBtn('resend', 'בדיקת חיבור Resend (לא שולח מייל)')),

    h('div', { class: 'card group' }, h('h3', { text: 'חתימה דיגיטלית · PowerDoc' }),
      setSecretRow(byName.POWERDOC_API_KEY), setSecretRow(byName.POWERDOC_ACCOUNT_TOKEN), testBtn('powerdoc', 'בדיקת חיבור PowerDoc (קריאה בלבד, לא שולח)'),
      h('div', { class: 'fld' }, h('label', { text: 'ספק חתימה' }), sel('signature_provider', st.signature_provider, [['mock', 'דמו (בדיקות בלבד)'], ['powerdoc', 'PowerDoc']])),
      h('div', { class: 'fld' }, h('label', { text: 'מי שולח ללקוח את בקשת החתימה' }),
        sel('powerdoc', pd.send_mode, [['provider', 'PowerDoc שולחת ללקוח (מומלץ)'], ['link', 'המערכת שלנו שולחת קישור']], (v) => ({ send_mode: v })),
        h('div', { class: 'muted small', text: 'כש־PowerDoc שולחת, הלקוח מקבל ממנה את הבקשה ואליך נשלח עדכון.' })),
      h('div', { class: 'fld' }, h('label', { text: 'ערוץ השליחה של PowerDoc' }), sel('powerdoc', pd.provider_target, [['Email', 'מייל מ־PowerDoc'], ['Phone', 'SMS מ־PowerDoc'], ['PhoneAndEmail', 'SMS מ־PowerDoc + מייל ממותג שלנו']], (v) => ({ provider_target: v })),
        h('div', { class: 'muted small', text: 'SMS נשלח רק למספר נייד ישראלי. ללקוח עם מספר מחו״ל PowerDoc שולחת מייל. WhatsApp לא זמין ב־API של PowerDoc.' })),
      h('div', { class: 'fld' }, h('label', { text: 'עותק חתום מ־PowerDoc ללקוח' }), sel('powerdoc', pd.email_notification, [['None', 'לא (מייל התודה שלנו כולל את הקובץ)'], ['WithSignedFile', 'כן, עם הקובץ החתום'], ['WithoutSignedFile', 'הודעה בלבד']], (v) => ({ email_notification: v }))),
      h('div', { class: 'fld' }, h('label', { text: 'תאריך החתימה במסמך' }), sel('signed_date_mode', st.signed_date_mode, [['send_date', 'יום השליחה לחתימה (ברירת מחדל)'], ['completion', 'יום השלמת החתימה']])),
      pdIds),

    h('div', { class: 'card group' }, h('h3', { text: 'חותמת וחתימה של החברה' }),
      h('p', { class: 'muted small', text: 'הקבצים נשמרים רק בתיקייה הפרטית בשרת ומוטבעים כתמונה במסמך. זו אינה חתימה קריפטוגרפית. רקע לבן מוסר אוטומטית.' }),
      h('div', { class: 'fields' }, assetCard('stamp', 'חותמת'), assetCard('signature', 'חתימה')),
      c.assets.real ? h('span', { class: 'pill ok', text: 'הקבצים האמיתיים רשומים' }) : h('span', { class: 'pill warn', text: 'עדיין קבצי דמו' })),

    h('div', { class: 'card group' }, h('h3', { text: 'WhatsApp' }), setSecretRow(byName.WA_ACCESS_TOKEN), setSecretRow(byName.WA_PHONE_NUMBER_ID), testBtn('whatsapp', 'בדיקת חיבור WhatsApp (לא שולח)')),
    h('div', { class: 'card group' }, h('h3', { text: 'הגנה מפני רובוטים · reCAPTCHA v3' }), setSecretRow(byName.RECAPTCHA_SECRET))));
}

// ---- detail -------------------------------------------------------------------------------------
let D = null, tab = 'data', edits = {}, enEdits = {}, pv = null, overlay = null, fieldErr = {};
async function detailView(id, keepTab = false) {
  const r = await api('GET', `/applications/${id}`);
  if (!r.ok) { $('#app').replaceChildren(h('div', { class: 'alert alert-err', text: errMsg(r.body) })); return; }
  if (!keepTab || D?.app.id !== id) { tab = 'data'; pv = null; overlay = null; }
  D = r.body; edits = {}; enEdits = {}; fieldErr = {};
  renderDetail();
}
function renderDetail() {
  const a = D.app, c = D.current;
  const tabs = [['data', 'פרטים ועריכה'], ['preview', 'תצוגה מקדימה והפקה'], ['sign', 'חתימה ומשלוחים'], ['audit', 'יומן פעולות']];
  const head = h('div', { class: 'row' },
    h('button', { class: 'btn btn-ghost', type: 'button', onclick: () => (location.hash = '#/') }, '→ כל הבקשות'), h('span', { class: 'spacer' }),
    me?.can_issue && a.status !== 'revoked' ? h('button', { class: 'btn btn-ghost', type: 'button', onclick: cancelAppDialog }, 'ביטול ההרשמה') : null,
    me?.can_issue ? h('button', { class: 'btn btn-ghost danger', type: 'button', onclick: deleteAppDialog }, 'מחיקה לצמיתות') : null);
  const title = h('div', { class: 'row' }, h('h1', { dir: 'auto', text: c.full_name || '—' }), pill(STATUS, a.status),
    a.manual_review ? h('span', { class: 'pill bad', text: 'בדיקה ידנית: ' + a.manual_review }) : null);
  const meta = h('p', { class: 'muted' }, `מסלול ${c.track} · ${eur(c.amount)} · ${a.client_language === 'he' ? 'עברית' : 'English'} · גרסה ${a.version} (רוויזיה ${a.current_revision}) · הוגשה ${fmtDate(a.submitted_at)} · אסמכתה `, h('span', { class: 'mono', text: a.id.slice(0, 8).toUpperCase() }));
  const tabbar = h('div', { class: 'tabs', role: 'tablist' }, ...tabs.map(([k, t]) => h('button', { type: 'button', role: 'tab', 'aria-selected': String(tab === k), onclick: () => { tab = k; renderDetail(); } }, t)));
  const body = h('div', { class: 'step' });
  if (tab === 'data') dataTab(body); else if (tab === 'preview') previewTab(body); else if (tab === 'sign') signTab(body); else auditTab(body);
  $('#app').replaceChildren(head, title, meta, blockersBox(D.blockers), tabbar, body);
}
function blockersBox(list) {
  if (!list?.length) return h('div', { class: 'blockers clear', text: '✓ אין חסמים להפקה. אפשר להפיק תצוגה מקדימה ולאשר.' });
  return h('div', { class: 'blockers' }, h('b', { text: 'חסמים לפני הפקה לחתימה:' }),
    h('ul', {}, ...list.map((b) => h('li', { text: `${BLOCKER[b.code] || b.code}${b.detail ? ' · ' + labelOf(b.detail.split(':')[0]) + (b.detail.includes(':') ? ': ' + (CODE[b.detail.split(':')[1]] || b.detail.split(':').slice(1).join(':')) : '') : ''}` }))));
}
const labelOf = (k) => (k === '_en_overrides' ? 'איות באנגלית' : schema.fields[k]?.labels?.he || k);
const CODE = { required: 'חסר', iban: 'IBAN לא תקין', date: 'תאריך לא תקין', choice: 'ערך לא מהרשימה', must_be_100: 'סך החלוקה אינו 100%', expired: 'פג תוקף', iban_or_account: 'נדרש IBAN או מספר חשבון' };

function fieldInput(k, val) {
  const f = schema.fields[k];
  const fmt = f.format;
  const editable = schema.editable.includes(k);
  const cur = k in edits ? edits[k] : val ?? '';
  const onv = (v) => { const orig = val ?? ''; if (String(v) === String(orig)) delete edits[k]; else edits[k] = v; renderSaveBar(); el.closest('.fld').classList.toggle('changed', k in edits); };
  let el;
  const opts = fmt.startsWith('enum:') ? Object.entries(schema.enums[fmt.slice(5)] || {}).map(([v, o]) => [v, o.he || v]) : fmt === 'yesno' ? [['yes', 'כן'], ['no', 'לא']] : fmt === 'country' ? Object.entries(schema.countries).map(([v, o]) => [v, o.he]) : null;
  if (opts) el = h('select', { disabled: !editable, onchange: (e) => onv(e.target.value) }, h('option', { value: '', text: '—' }), ...opts.map(([v, t]) => h('option', { value: v, selected: String(cur) === v, text: t })));
  else if (fmt === 'countries') el = h('input', { type: 'text', value: Array.isArray(cur) ? cur.join(', ') : cur, disabled: !editable, class: 'ltr', dir: 'ltr', oninput: (e) => onv(e.target.value.split(/[,\s]+/).filter(Boolean).map((x) => x.toUpperCase())) });
  else el = h('input', { type: fmt === 'date' ? 'date' : 'text', value: cur, disabled: !editable, dir: ['email', 'phone', 'iban', 'bic', 'digits_text', 'eur', 'percent', 'int', 'latin_upper', 'date'].includes(fmt) ? 'ltr' : 'auto', oninput: (e) => onv(e.target.value) });
  return el;
}
function dataTab(body) {
  const c = D.current, o = D.original;
  const total = schema.steps.length;
  const groups = schema.steps.map((s, i) => ({ id: 'sec-' + s.id, num: i + 1, title: s.he, keys: s.keys.filter((k) => schema.fields[k] && !schema.fields[k].process_only) }));
  const adminKeys = Object.keys(schema.fields).filter((k) => schema.fields[k].source === 'admin' && (!schema.fields[k].when || (schema.fields[k].when.in || []).includes(c.track)));
  groups.unshift({ id: 'sec-admin', num: null, title: 'תנאים מסחריים', note: 'ממולא על ידי המנהל לפני ההפקה', keys: adminKeys });
  const visibleKeys = (g) => g.keys.filter((k) => {
    const w = schema.fields[k].when;
    if (!w) return true;
    if (w.beneficiary) return c.nominate === 'yes' && w.beneficiary <= (parseInt(c.beneficiary_count, 10) || 1);
    if (w.in) return w.in.includes(c[w.field]);
    return true;
  });
  const shown = groups.filter((g) => visibleKeys(g).length);
  body.append(h('nav', { class: 'sec-index', 'aria-label': 'חלקי הטופס' }, ...shown.map((g) => h('a', { href: '#', onclick: (e) => { e.preventDefault(); document.getElementById(g.id)?.scrollIntoView({ behavior: 'smooth', block: 'start' }); } },
    g.num ? h('span', { class: 'n', text: String(g.num) }) : null, g.title))));
  const fieldEl = (k, inSub) => {
      const origin = D.origin[k];
      const label = inSub ? labelOf(k).replace(/^מוטב \d+\s*·\s*/, '') : labelOf(k);
      const changedFromOriginal = JSON.stringify(o[k] ?? null) !== JSON.stringify(c[k] ?? null);
      return h('div', { class: 'fld' + (fieldErr[k] ? ' bad' : '') },
        h('label', {}, label, origin ? h('span', { class: 'src ' + (origin.source === 'admin' ? 'admin' : ''), text: origin.source === 'admin' ? `נערך ע״י מנהל · ר${origin.rev}` : 'לקוח' }) : null),
        fieldInput(k, c[k]),
        changedFromOriginal ? h('div', { class: 'orig' }, 'במקור: ', h('s', { dir: 'auto', text: Array.isArray(o[k]) ? o[k].join(', ') : String(o[k] ?? '—') })) : null,
        fieldErr[k] ? h('div', { class: 'err small', text: fieldErr[k] }) : null);
  };
  // numbered blocks inside a step (beneficiary_2_*, tax_1_*) become their own sub-cards, like in the form
  const SUB = { beneficiary: (n) => `מוטב ${n}`, tax: (n) => `תושבות מס ${n}` };
  for (const g of shown) {
    const keys = visibleKeys(g);
    const plain = [], subs = new Map();
    for (const k of keys) { const m = k.match(/^(beneficiary|tax)_(\d)_/); if (m) { const id = m[1] + m[2]; if (!subs.has(id)) subs.set(id, { title: SUB[m[1]](m[2]), keys: [] }); subs.get(id).keys.push(k); } else plain.push(k); }
    body.append(h('section', { class: 'card group sec', id: g.id },
      h('header', { class: 'sec-head' }, g.num ? h('span', { class: 'sec-num', text: String(g.num) }) : h('span', { class: 'sec-num admin', text: '€' }),
        h('div', {}, h('h3', { text: g.title }), h('div', { class: 'muted small', text: g.num ? `שלב ${g.num} מתוך ${total} בטופס` : g.note }))),
      plain.length ? h('div', { class: 'fields' }, ...plain.map((k) => fieldEl(k))) : null,
      ...[...subs.values()].map((sg) => h('div', { class: 'subgroup' }, h('h4', { text: sg.title }), h('div', { class: 'fields' }, ...sg.keys.map((k) => fieldEl(k, true)))))));
  }
  // English spellings (Hebrew free text must have an approved English form for the English half)
  const heb = Object.keys(D.en_preview).filter((k) => /[֐-׿]/.test(String(c[k] || '')));
  if (heb.length) {
    const ov = c._en_overrides || {};
    body.append(h('div', { class: 'card group' }, h('h3', { text: 'איות באנגלית לחלק האנגלי של המסמך' }), h('p', { class: 'muted small', text: 'שדות טקסט שהוזנו בעברית. יש לאשר איות לטיני לכל שדה. אין תעתיק אוטומטי.' }),
      h('div', { class: 'fields' }, ...heb.map((k) => {
        const cur = enEdits[k] || ov[k] || { value: '', approved: false };
        const inp = h('input', { type: 'text', value: cur.value, dir: 'ltr', placeholder: 'Latin spelling', oninput: (e) => { enEdits[k] = { ...cur, ...(enEdits[k] || {}), value: e.target.value }; renderSaveBar(); } });
        const chk = h('input', { type: 'checkbox', checked: !!cur.approved, onchange: (e) => { enEdits[k] = { ...cur, ...(enEdits[k] || {}), approved: e.target.checked }; renderSaveBar(); } });
        return h('div', { class: 'fld' + (fieldErr['en:' + k] ? ' bad' : '') }, h('label', {}, labelOf(k), h('span', { class: 'src', dir: 'auto', text: c[k] })), inp,
          h('label', { class: 'small' }, chk, ' איות מאושר'), fieldErr['en:' + k] ? h('div', { class: 'err small', text: fieldErr['en:' + k] }) : null);
      }))));
  }
  // passport + history
  const pass = D.documents.filter((d) => d.kind === 'passport');
  if (!pass.length) pass.none = true;
  body.append(h('div', { class: 'card group' }, h('h3', { text: 'דרכון והיסטוריית שינויים' }),
    pass.none ? h('p', { class: 'muted small', text: 'לא צורף צילום דרכון (לא חובה).' }) : null,
    h('p', {}, ...pass.map((d) => h('a', { href: `${API}/applications/${D.app.id}/documents/${d.id}`, target: '_blank', rel: 'noopener', text: `צפייה בצילום הדרכון (${d.mime}, ${(d.size_bytes / 1024).toFixed(0)}KB)` }))),
    D.history.length ? h('ul', { class: 'hist' }, ...D.history.map((x) => h('li', {}, `ר${x.rev} · ${fmtDate(x.at)} · ${x.keys.map(labelOf).join(', ')} · סיבה: ${x.reason}`))) : h('p', { class: 'muted small', text: 'אין שינויים מאז ההגשה.' })));
  body.append(h('div', { class: 'sticky-save', id: 'savebar' }));
  renderSaveBar();
}
function renderSaveBar() {
  const bar = $('#savebar'); if (!bar) return;
  const n = Object.keys(edits).length + Object.keys(enEdits).length;
  const canEdit = me.role !== 'viewer';
  const reason = h('input', { type: 'text', id: 'reason', placeholder: 'סיבת השינוי (חובה)', maxlength: 300 });
  bar.replaceChildren(h('div', { class: 'row' }, h('span', { class: 'muted', text: n ? `${n} שינויים שלא נשמרו` : 'אין שינויים' }), h('span', { class: 'spacer' }),
    n && canEdit ? reason : null,
    h('button', { class: 'btn btn-ghost', type: 'button', disabled: !n, onclick: () => detailView(D.app.id, true) }, 'ביטול'),
    h('button', { class: n ? 'btn btn-ghost' : 'btn btn-ghost', type: 'button', disabled: !n || !canEdit, onclick: () => save($('#reason')?.value || '') }, 'שמירה'),
    me.can_issue ? h('button', { class: 'btn btn-primary', type: 'button', id: 'savesend', disabled: !canEdit, onclick: () => saveAndSend($('#reason')?.value || '') }, n ? 'שמירה ושליחה לחתימה' : 'שליחה לחתימה') : null));
}
/** Save (if anything changed), build the 14-page preview, and open the issue confirmation (PowerDoc / configured provider). */
async function saveAndSend(reason) {
  const n = Object.keys(edits).length + Object.keys(enEdits).length;
  if (n && !(await save(reason))) return;
  tab = 'preview'; renderDetail();
  await runPreview();
  if (!pv) return;
  if (pv.already_issued) { toast('כבר קיימת גרסה פעילה שנשלחה לחתימה'); return; }
  if (pv.blockers.length) { toast('יש פרטים שצריך להשלים לפני שליחה לחתימה. הם מסומנים למעלה.'); return; }
  issueDialog();
}
async function save(reason) {
  const body = { changes: edits, reason };
  if (Object.keys(enEdits).length) body.en_overrides = enEdits;
  const r = await api('PATCH', `/applications/${D.app.id}`, body, { 'if-match': `"${D.app.version}"` });
  if (!r.ok) {
    if (r.body.errors) { fieldErr = Object.fromEntries(Object.entries(r.body.errors).map(([k, v]) => [k, v])); renderDetail(); }
    toast(errMsg(r.body)); return false;
  }
  toast(r.body.changed.length ? `נשמר · גרסה ${r.body.version}` : 'לא היו שינויים');
  await detailView(D.app.id, true);
  return true;
}

// ---- preview + issue ---------------------------------------------------------------------------
function previewTab(body) {
  overlay = overlay || { scale: 1.05, dx: 20, dy: 1, sig_ratio: 0.8, sig_dx: -56, sig_dy: -5 };
  const slider = (k, lbl, min, max, step) => {
    const out = h('span', { class: 'mono', text: String(overlay[k]) });
    return h('div', {}, h('label', {}, lbl, out), h('input', { type: 'range', min, max, step, value: overlay[k], oninput: (e) => { overlay[k] = +e.target.value; out.textContent = e.target.value; } }));
  };
  body.append(h('div', { class: 'card group' },
    h('h3', { text: 'חותמת וחתימה של סיוון (עמודים 7 ו־14)' }),
    h('p', { class: 'muted small', text: 'החותמת והחתימה מוצבות באותו מרכז, החתימה מעל החותמת, בתוך שדה המורשה בלבד (172×55pt). אזור החתימה של המשקיע נשאר פנוי. בתצוגה המקדימה מופיע סימן מים, ובמסמך הסופי לא.' }),
    h('div', { class: 'sliders' }, slider('scale', 'גודל', 0.5, 1.3, 0.02), slider('dx', 'הזזה אופקית (pt)', -40, 40, 1), slider('dy', 'הזזה אנכית (pt)', -12, 12, 1), slider('sig_ratio', 'יחס חתימה/חותמת', 0.5, 1.2, 0.02), slider('sig_dx', 'מיקום החתימה ביחס לחותמת, אופקי (pt)', -90, 60, 1), slider('sig_dy', 'מיקום החתימה ביחס לחותמת, אנכי (pt)', -30, 20, 1)),
    h('div', { class: 'row' }, h('button', { class: 'btn btn-primary', type: 'button', id: 'pvbtn', onclick: runPreview }, pv ? 'הפקת תצוגה מחדש' : 'הפקת תצוגה מקדימה'),
      pv ? h('a', { class: 'btn btn-ghost', href: `${API}/applications/${D.app.id}/preview.pdf`, target: '_blank', rel: 'noopener' }, 'פתיחת PDF מלא') : null,
      h('span', { class: 'spacer' }),
      pv && me.can_issue ? h('button', { class: 'btn btn-primary', type: 'button', disabled: !!pv.blockers.length || pv.already_issued, onclick: issueDialog }, 'הפק לחתימה') : null)));
  if (!pv) return;
  if (pv.errors?.length) body.append(h('div', { class: 'alert alert-err' }, h('b', { text: 'שגיאות בהצבת ערכים: ' }), pv.errors.map((e) => `${e.target || ''} (עמ׳ ${e.page || '?'}): ${e.msg || e.code}`).join(' · ')));
  if (pv.blockers.length) body.append(blockersBox(pv.blockers));
  if (pv.already_issued) body.append(h('div', { class: 'alert alert-info', text: 'כבר קיימת גרסה פעילה שהופקה לחתימה. כדי לשנות יש לבטל אותה בלשונית "חתימה ומשלוחים".' }));
  body.append(h('div', { class: 'pages' }, ...pv.pngs.map((src, i) => h('figure', { class: i === 6 || i === 13 ? 'sig' : '' }, h('img', { src, alt: `עמוד ${i + 1}`, loading: 'lazy' }),
    h('figcaption', { text: `עמוד ${i + 1}${i < 7 ? ' · עברית' : ' · English'}${i === 6 || i === 13 ? ' · חותמת וחתימה' : ''}` })))));
}
async function runPreview() {
  const b = $('#pvbtn'); b.disabled = true; b.textContent = 'מפיק…';
  const r = await api('POST', `/applications/${D.app.id}/preview`, { overlay });
  if (!r.ok) { toast(errMsg(r.body)); b.disabled = false; return; }
  pv = r.body; renderDetail();
}
function issueDialog() {
  const c = pv.confirm;
  const chk = h('input', { type: 'checkbox', id: 'iconf' });
  const go = h('button', { class: 'btn btn-primary', type: 'button', disabled: true, onclick: async () => {
    go.disabled = true; go.textContent = 'מאשר…';
    const r = await api('POST', `/applications/${D.app.id}/issue`, { version: pv.version, preview_hash: pv.preview_hash, overlay }, { 'idempotency-key': key });
    closeModal();
    if (!r.ok) { toast(errMsg(r.body)); if (r.body.blockers) { pv.blockers = r.body.blockers; renderDetail(); } return; }
    toast('אושר. המסמך מוכן לשליחה ללקוח בתור המשלוחים.');
    tab = 'sign'; pv = null; await detailView(D.app.id, true);
  } }, 'אישור והפקה לחתימה');
  const key = uuid();   // one key per dialog: a double click never creates two approvals
  chk.addEventListener('change', () => (go.disabled = !chk.checked));
  openModal(h('div', { class: 'dialog', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'dlg-t' },
    h('h2', { id: 'dlg-t', text: 'אישור והפקה לחתימה' }),
    h('dl', {}, h('dt', { text: 'נמען (לקוח)' }), h('dd', { class: 'mono', text: c.recipient }), h('dt', { text: 'נייד' }), h('dd', { class: 'mono', text: c.phone + (c.wa_opt_in ? ' · WhatsApp מאושר' : ' · ללא WhatsApp') }),
      h('dt', { text: 'פרויקט' }), h('dd', { text: c.project }), h('dt', { text: 'סכום' }), h('dd', { text: c.amount }), h('dt', { text: 'מסלול' }), h('dd', { text: c.track }),
      h('dt', { text: 'תנאים' }), h('dd', { text: c.terms.join(' · ') || '—' }), h('dt', { text: 'תיקונים' }), h('dd', { text: c.corrections.join(' · ') || 'אין' }),
      h('dt', { text: 'תאריך אישור' }), h('dd', { text: new Date().toLocaleDateString('he-IL', { timeZone: 'Asia/Jerusalem' }) + ' (שעון ישראל)' })),
    h('div', { class: 'warn', text: 'באישור, החותמת והחתימה שלך יוטמעו בעמודים 7 ו־14 של הגרסה הזו בדיוק, והמסמך יישלח ללקוח לחתימה במייל (עם העתק גלוי אליך) וב־WhatsApp אם אושר. הטמעת התמונות אינה חתימה דיגיטלית קריפטוגרפית.' }),
    h('label', { class: 'check' }, chk, h('span', { text: 'בדקתי את התצוגה המקדימה ואת הפרטים, ואני מאשר/ת את הגרסה הזו לחתימה.' })),
    h('div', { class: 'nav' }, h('button', { class: 'btn btn-ghost', type: 'button', onclick: closeModal }, 'ביטול'), go)));
}
function openModal(content) { const m = $('#modal'); m.replaceChildren(content); m.hidden = false; m.onclick = (e) => { if (e.target === m) closeModal(); }; document.addEventListener('keydown', escClose); }
function closeModal() { $('#modal').hidden = true; document.removeEventListener('keydown', escClose); }
function escClose(e) { if (e.key === 'Escape') closeModal(); }

// ---- signature + delivery ----------------------------------------------------------------------
function signTab(body) {
  const env = D.envelopes[D.envelopes.length - 1];
  const acts = env ? D.page_actions.filter((p) => p.envelope_id === env.id) : [];
  const docs = D.documents.filter((d) => d.kind !== 'passport');
  body.append(h('div', { class: 'card group' }, h('h3', { text: `מעטפת חתימה · ספק: ${D.provider}${D.provider === 'mock' ? ' (סביבת בדיקות, אינה חתימה אמיתית)' : ''}` }),
    env ? h('div', { class: 'row' },
      h('div', {}, h('div', { class: 'counter', text: `${new Set(acts.map((a) => a.page)).size}/14` }), h('div', { class: 'muted small', text: 'עמודים שנחתמו (מאומת מול הספק)' })),
      h('dl', { class: 'kv' }, h('dt', { text: 'סטטוס' }), h('dd', {}, h('span', { class: 'pill', text: env.status })), h('dt', { text: 'גרסה' }), h('dd', { text: `ר${env.revision}` }),
        h('dt', { text: 'נוצרה' }), h('dd', { text: fmtDate(env.created_at) }), h('dt', { text: 'הושלמה' }), h('dd', { text: fmtDate(env.completed_at) || '—' }),
        h('dt', { text: 'SHA-256 מונפק' }), h('dd', { class: 'mono', text: env.issued_sha256 || '—' }), h('dt', { text: 'SHA-256 חתום' }), h('dd', { class: 'mono', text: env.signed_sha256 || '—' })))
      : h('p', { class: 'muted', text: 'טרם הופקה מעטפה לחתימה.' }),
    h('div', { class: 'row' },
      env && ['sent', 'partial'].includes(env.status) && me.role !== 'viewer' ? [
        h('button', { class: 'btn btn-small', type: 'button', onclick: () => resend('email') }, 'שליחה חוזרת במייל'),
        h('button', { class: 'btn btn-small', type: 'button', onclick: () => resend('whatsapp') }, 'שליחה חוזרת ב־WhatsApp')] : null,
      h('span', { class: 'spacer' }),
      D.approvals.some((a) => a.status === 'active') && me.role === 'issuer' ? h('button', { class: 'btn btn-ghost', type: 'button', onclick: revokeDialog }, 'ביטול הגרסה שהופקה') : null)));
  body.append(h('div', { class: 'card group' }, h('h3', { text: 'מסמכים שמורים (לא ניתנים לשינוי)' }), docs.length ? h('table', {}, h('thead', {}, h('tr', {}, ...['סוג', 'גרסה', 'גודל', 'SHA-256', 'נוצר', ''].map((t) => h('th', { text: t })))),
    h('tbody', {}, ...docs.map((d) => h('tr', {}, h('td', { text: { issued: 'מסמך שהופק', signed: 'מסמך חתום', evidence: 'יומן ראיות מהספק' }[d.kind] || d.kind }), h('td', { text: `ר${d.revision}` }), h('td', { text: `${(d.size_bytes / 1024).toFixed(0)}KB` }),
      h('td', { class: 'mono', text: d.sha256.slice(0, 16) + '…' }), h('td', { text: fmtDate(d.created_at) }), h('td', {}, h('a', { href: `${API}/applications/${D.app.id}/documents/${d.id}`, target: '_blank', rel: 'noopener', text: 'פתיחה' }))))))
    : h('p', { class: 'muted', text: 'אין עדיין מסמכים.' })));
  body.append(h('div', { class: 'card group' }, h('h3', { text: 'תור משלוחים ומשימות' }), h('table', {}, h('thead', {}, h('tr', {}, ...['משימה', 'נמען', 'סטטוס', 'ניסיונות', 'שגיאה אחרונה', 'עודכן', ''].map((t) => h('th', { text: t })))),
    h('tbody', {}, ...D.jobs.map((j) => h('tr', {}, h('td', { text: JOB[j.job] || j.job }), h('td', { class: 'mono', text: j.recipient_id }), h('td', {}, pill(JOBST, j.status)), h('td', { text: j.attempts }),
      h('td', { class: 'small', dir: 'ltr', text: j.last_error || '' }), h('td', { class: 'muted small', text: fmtDate(j.updated_at) }),
      h('td', {}, ['blocked', 'dead', 'unknown', 'failed'].includes(j.status) && me.role !== 'viewer' ? h('button', { class: 'btn btn-small', type: 'button', onclick: () => retry(j.id) }, 'ניסיון חוזר') : null,
        me.staging && /^mock-(mail|wa)-/.test(j.provider_ref || '') ? h('a', { class: 'btn btn-small', href: `${API}/applications/${D.app.id}/mock-message/${j.id}`, target: '_blank', rel: 'noopener', text: 'הצגת ההודעה (דמו)' }) : null)))))));
}
async function resend(channel) { const r = await api('POST', `/applications/${D.app.id}/resend`, { channel }); toast(r.ok ? 'נוסף לתור המשלוחים' : errMsg(r.body)); detailView(D.app.id, true); }
async function retry(id) { const r = await api('POST', `/jobs/${id}/retry`, {}); toast(r.ok ? 'הוחזר לתור' : errMsg(r.body)); detailView(D.app.id, true); }
function revokeDialog() {
  const reason = h('input', { type: 'text', placeholder: 'סיבת הביטול (חובה)' });
  openModal(h('div', { class: 'dialog', role: 'dialog', 'aria-modal': 'true' }, h('h2', { text: 'ביטול הגרסה שהופקה' }),
    h('div', { class: 'warn', text: 'הביטול מבטל את המעטפה אצל ספק החתימה, מנטרל את כל הקישורים ועוצר משלוחים פתוחים. אם הלקוח כבר השלים חתימה, אי אפשר לבטל והבקשה תסומן לבדיקה ידנית.' }),
    h('div', { class: 'f' }, reason),
    h('div', { class: 'nav' }, h('button', { class: 'btn btn-ghost', type: 'button', onclick: closeModal }, 'חזרה'),
      h('button', { class: 'btn btn-primary', type: 'button', onclick: async () => { const r = await api('POST', `/applications/${D.app.id}/revoke`, { reason: reason.value }); closeModal(); toast(r.ok ? 'הגרסה בוטלה' : errMsg(r.body)); detailView(D.app.id, true); } }, 'ביטול הגרסה'))));
}

const codeField = () => (me?.mfa_required === false ? null : h('input', { type: 'text', inputmode: 'numeric', maxlength: '6', dir: 'ltr', placeholder: 'קוד אימות (6 ספרות)', autocomplete: 'one-time-code' }));
function cancelAppDialog() {
  const reason = h('input', { type: 'text', placeholder: 'סיבת הביטול (חובה)' });
  const code = codeField();
  const err = h('div', { class: 'err small' });
  openModal(h('div', { class: 'dialog', role: 'dialog', 'aria-modal': 'true' }, h('h2', { text: 'ביטול ההרשמה' }),
    h('p', { text: 'הבקשה תסומן כ"בוטלה". הנתונים, המסמכים והיומן נשמרים, ואפשר לחזור אליה בהמשך.' }),
    h('div', { class: 'warn', text: 'אם נשלח ללקוח קישור לחתימה שעוד לא נחתם, הקישור ייחסם גם אצל PowerDoc. משלוחים שעוד לא יצאו יבוטלו. מסמך שכבר נחתם נשאר שמור.' }),
    h('div', { class: 'f' }, reason), code ? h('div', { class: 'f' }, code) : null, err,
    h('div', { class: 'nav' }, h('button', { class: 'btn btn-ghost', type: 'button', onclick: closeModal }, 'חזרה'),
      h('button', { class: 'btn btn-primary', type: 'button', onclick: async () => {
        const r = await api('POST', `/applications/${D.app.id}/cancel`, { reason: reason.value, totp: code?.value || '' });
        if (!r.ok) { err.textContent = errMsg(r.body); return; }
        closeModal(); toast('ההרשמה בוטלה'); detailView(D.app.id, true); } }, 'ביטול ההרשמה'))));
}
function deleteAppDialog() {
  const ref = D.app.id.slice(0, 8).toUpperCase();
  const reason = h('input', { type: 'text', placeholder: 'סיבת המחיקה (חובה)' });
  const conf = h('input', { type: 'text', dir: 'ltr', placeholder: ref, autocomplete: 'off' });
  const code = codeField();
  const err = h('div', { class: 'err small' });
  openModal(h('div', { class: 'dialog', role: 'dialog', 'aria-modal': 'true' }, h('h2', { text: 'מחיקה לצמיתות' }),
    h('div', { class: 'warn', text: 'הפעולה בלתי הפיכה. יימחקו כל פרטי הבקשה, הגרסאות, צילום הדרכון, המסמכים (כולל מסמך חתום), הקבצים ויומן הפעולות. קישור חתימה פתוח ייחסם קודם אצל PowerDoc. ביומן הכללי נשמרים רק מספר האסמכתה, הסיבה ומי מחק.' }),
    h('div', { class: 'f' }, reason),
    h('label', { class: 'small', text: `לאישור, הקלידו את מספר האסמכתה ${ref}` }), h('div', { class: 'f' }, conf), code ? h('div', { class: 'f' }, code) : null, err,
    h('div', { class: 'nav' }, h('button', { class: 'btn btn-ghost', type: 'button', onclick: closeModal }, 'חזרה'),
      h('button', { class: 'btn btn-primary danger', type: 'button', onclick: async () => {
        const r = await api('POST', `/applications/${D.app.id}/delete`, { reason: reason.value, confirm: conf.value, totp: code?.value || '' });
        if (!r.ok) { err.textContent = errMsg(r.body); return; }
        closeModal(); toast(`הבקשה ${ref} נמחקה`); location.hash = '#/'; } }, 'מחיקה לצמיתות'))));
}

// ---- audit ------------------------------------------------------------------------------------
const ACTION_HE = {
  submitted: 'הטופס הוגש', viewed: 'צפייה בבקשה', edited: 'עריכת פרטים', preview: 'הופקה תצוגה מקדימה', approved_for_signature: 'אושר ונשלח לחתימה',
  envelope_created: 'נוצר מסמך לחתימה', page_signed: 'עמוד נחתם', signature_verified: 'החתימה אומתה ונשמרה', signed_verified: 'החתימה אומתה',
  document_viewed: 'צפייה במסמך', signed_copy_downloaded: 'הורדת עותק חתום', gateway_otp_sent: 'נשלח קוד אימות ללקוח', gateway_verified: 'הלקוח אומת',
  resend_requested: 'בקשה לשליחה חוזרת', job_retry: 'ניסיון חוזר במשימה', job_blocked: 'משימה נחסמה', job_dead_alert: 'משימה נכשלה', job_unknown_result: 'תוצאת משימה לא ידועה',
  mock_message_viewed: 'צפייה בהודעת דמו', reconcile_found_completed: 'התאמה: נמצאה חתימה שהושלמה', webhook_old_version_rejected: 'עדכון ספק לגרסה ישנה נדחה',
  provider_cancel_failed: 'ביטול אצל הספק נכשל', seal_failed: 'החתמה נכשלה', blocker_secure_attachment_unavailable: 'קובץ מאובטח לא זמין', draft_created: 'נוצרה טיוטה', application_cancelled: 'ההרשמה בוטלה', revoked: 'הגרסה שהופקה בוטלה', application_deleted: 'בקשה נמחקה', login: 'כניסה לניהול',
};
const DETAIL_HE = { keys: 'שדות', reason: 'סיבה', contact_reverify: 'אימות פרטי קשר מחדש', revision: 'רוויזיה', approved_date_il: 'תאריך אישור', provider: 'ספק',
  pages: 'עמודים', email_verified: 'מייל אומת', phone_verified: 'נייד אומת', content_version: 'גרסת טופס', envelope: 'מסמך', preview_hash: 'טביעת תצוגה',
  issued_sha256: 'טביעת מסמך שהופק', signed_sha256: 'טביעת מסמך חתום', job: 'משימה', error: 'שגיאה', kind: 'סוג', previous_status: 'סטטוס קודם', ref: 'אסמכתה', mfa: 'אימות דו־שלבי' };
const VALUE_HE = { issued: 'מסמך שהופק לחתימה', signed: 'מסמך חתום', evidence: 'תיעוד חתימה', passport: 'צילום דרכון', stamp: 'חותמת', signature: 'חתימה' };
function detailChips(d) {
  if (!d || typeof d !== 'object' || !Object.keys(d).length) return null;
  const val = (k, v) => {
    if (typeof v === 'boolean') return v ? 'כן' : 'לא';
    if (Array.isArray(v)) return v.map((x) => (k === 'keys' ? labelOf(x) : String(x))).join(', ');
    if (v && typeof v === 'object') return JSON.stringify(v);
    const t = String(v ?? '');
    if (k === 'kind' && VALUE_HE[t]) return VALUE_HE[t];
    return /sha256|hash|envelope/.test(k) && t.length > 16 ? t.slice(0, 12) + '…' : t;
  };
  return h('dl', { class: 'audit-dl' }, ...Object.entries(d).flatMap(([k, v]) => [h('dt', { text: DETAIL_HE[k] || k }), h('dd', { dir: 'auto', title: typeof v === 'string' ? v : '', text: val(k, v) })]));
}
async function auditTab(body) {
  const r = await api('GET', `/applications/${D.app.id}/audit`);
  if (!r.ok) return;
  const rows = r.body, views = rows.filter((e) => e.action === 'viewed').length;
  let showViews = false;
  const who = (e) => e.actor === 'client' ? 'הלקוח' : e.actor === 'system' ? 'המערכת' : e.actor_name || 'מנהל';
  const wrap = h('div', { class: 'audit-wrap' });
  const draw = () => {
    const list = rows.filter((e) => showViews || e.action !== 'viewed');
    wrap.replaceChildren(h('table', { class: 'audit' },
      h('colgroup', {}, h('col', { class: 'c-time' }), h('col', { class: 'c-who' }), h('col', { class: 'c-act' }), h('col')),
      h('thead', {}, h('tr', {}, ...['זמן', 'מבצע', 'פעולה', 'פרטים'].map((t) => h('th', { text: t })))),
      h('tbody', {}, ...list.map((e) => h('tr', {}, h('td', { class: 'muted small', text: fmtDate(e.at) }), h('td', { text: who(e) }),
        h('td', {}, ACTION_HE[e.action] || e.action), h('td', {}, detailChips(e.details)))))));
  };
  const toggle = h('label', { class: 'small muted audit-toggle' }, h('input', { type: 'checkbox', onchange: (ev) => { showViews = ev.target.checked; draw(); } }), ` הצגת צפיות בבקשה (${views})`);
  draw();
  body.append(h('div', { class: 'card group' }, h('div', { class: 'audit-head' }, h('h3', { text: 'יומן פעולות' }), views ? toggle : null), wrap));
}

route();
