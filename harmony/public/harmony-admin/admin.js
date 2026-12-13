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
  csrf: 'פג תוקף האבטחה של הדף. התחברו מחדש.', read_only: 'הרשאת צפייה בלבד.', render_preview_first: 'יש להפיק תצוגה מקדימה תחילה.', validation: 'יש שדות לא תקינים.' };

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
  return listView();
}
function whoBar() {
  $('#who').replaceChildren(...(me ? [h('span', { text: `${me.name || me.email} · ${me.role === 'issuer' ? 'מאשר/ת' : me.role === 'editor' ? 'עורך/ת' : 'צפייה'}` }),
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
  const r = await api('GET', '/applications');
  if (!r.ok) return;
  const { items, alerts } = r.body;
  const rows = items.map((a) => h('tr', { class: 'click', tabindex: '0', onclick: () => (location.hash = `#/applications/${a.id}`), onkeydown: (e) => e.key === 'Enter' && (location.hash = `#/applications/${a.id}`) },
    h('td', {}, h('b', { dir: 'auto', text: a.name || '—' }), h('div', { class: 'muted small mono', text: a.id.slice(0, 8).toUpperCase() })),
    h('td', { text: a.track }), h('td', { text: eur(a.amount) }), h('td', { text: a.lang === 'he' ? 'עברית' : 'English' }),
    h('td', {}, pill(STATUS, a.status), a.manual_review ? h('span', { class: 'pill bad', text: ' בדיקה ידנית' }) : null),
    h('td', { class: 'muted', text: fmtDate(a.submitted_at) }), h('td', { class: 'muted', text: fmtDate(a.updated_at) })));
  $('#app').replaceChildren(h('div', { class: 'step' },
    h('div', { class: 'row' }, h('h1', { text: 'בקשות הצטרפות' }), h('span', { class: 'spacer' }), h('span', { class: 'muted', text: `${items.length} בקשות` })),
    alerts.dead_or_unknown_jobs ? h('div', { class: 'alert alert-err', text: `${alerts.dead_or_unknown_jobs} משימות שליחה נכשלו או שתוצאתן לא ידועה. בדקו בכרטיס הבקשה.` }) : null,
    h('div', { class: 'card' }, items.length ? h('table', {}, h('thead', {}, h('tr', {}, ...['שם', 'מסלול', 'סכום', 'שפה', 'סטטוס', 'הוגשה', 'עודכנה'].map((t) => h('th', { text: t })))), h('tbody', {}, rows))
      : h('p', { class: 'muted', text: 'אין עדיין בקשות.' }))));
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
    h('button', { class: 'btn btn-ghost', type: 'button', onclick: () => (location.hash = '#/') }, '→ כל הבקשות'), h('span', { class: 'spacer' }));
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
const labelOf = (k) => schema.fields[k]?.labels?.he || k;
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
  const groups = schema.steps.map((s) => ({ title: s.he, keys: s.keys.filter((k) => schema.fields[k] && !schema.fields[k].process_only) }));
  const adminKeys = Object.keys(schema.fields).filter((k) => schema.fields[k].source === 'admin' && (!schema.fields[k].when || (schema.fields[k].when.in || []).includes(c.track)));
  groups.unshift({ title: 'תנאים מסחריים (ממולא ע״י המנהל)', keys: adminKeys });
  for (const g of groups) {
    const keys = g.keys.filter((k) => {
      const w = schema.fields[k].when;
      if (!w) return true;
      if (w.beneficiary) return c.nominate === 'yes' && w.beneficiary <= (parseInt(c.beneficiary_count, 10) || 1);
      if (w.in) return w.in.includes(c[w.field]);
      return true;
    });
    if (!keys.length) continue;
    body.append(h('div', { class: 'card group' }, h('h3', { text: g.title }), h('div', { class: 'fields' }, ...keys.map((k) => {
      const origin = D.origin[k];
      const changedFromOriginal = JSON.stringify(o[k] ?? null) !== JSON.stringify(c[k] ?? null);
      return h('div', { class: 'fld' + (fieldErr[k] ? ' bad' : '') },
        h('label', {}, labelOf(k), origin ? h('span', { class: 'src ' + (origin.source === 'admin' ? 'admin' : ''), text: origin.source === 'admin' ? `נערך ע״י מנהל · ר${origin.rev}` : 'לקוח' }) : null),
        fieldInput(k, c[k]),
        changedFromOriginal ? h('div', { class: 'orig' }, 'במקור: ', h('s', { dir: 'auto', text: Array.isArray(o[k]) ? o[k].join(', ') : String(o[k] ?? '—') })) : null,
        fieldErr[k] ? h('div', { class: 'err small', text: fieldErr[k] }) : null);
    }))));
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
  overlay = overlay || { scale: 1, dx: 0, dy: 0, sig_ratio: 0.92 };
  const slider = (k, lbl, min, max, step) => {
    const out = h('span', { class: 'mono', text: String(overlay[k]) });
    return h('div', {}, h('label', {}, lbl, out), h('input', { type: 'range', min, max, step, value: overlay[k], oninput: (e) => { overlay[k] = +e.target.value; out.textContent = e.target.value; } }));
  };
  body.append(h('div', { class: 'card group' },
    h('h3', { text: 'חותמת וחתימה של סיוון (עמודים 7 ו־14)' }),
    h('p', { class: 'muted small', text: 'החותמת והחתימה מוצבות באותו מרכז, החתימה מעל החותמת, בתוך שדה המורשה בלבד (172×55pt). אזור החתימה של המשקיע נשאר פנוי. בתצוגה המקדימה מופיע סימן מים, ובמסמך הסופי לא.' }),
    h('div', { class: 'sliders' }, slider('scale', 'גודל', 0.5, 1.3, 0.02), slider('dx', 'הזזה אופקית (pt)', -40, 40, 1), slider('dy', 'הזזה אנכית (pt)', -12, 12, 1), slider('sig_ratio', 'יחס חתימה/חותמת', 0.5, 1.2, 0.02)),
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

// ---- audit ------------------------------------------------------------------------------------
async function auditTab(body) {
  const r = await api('GET', `/applications/${D.app.id}/audit`);
  if (!r.ok) return;
  body.append(h('div', { class: 'card' }, h('table', {}, h('thead', {}, h('tr', {}, ...['זמן', 'מבצע', 'פעולה', 'פרטים'].map((t) => h('th', { text: t })))),
    h('tbody', {}, ...r.body.map((e) => h('tr', {}, h('td', { class: 'muted small', text: fmtDate(e.at) }), h('td', { class: 'mono', text: e.actor.length > 20 ? e.actor.slice(0, 8) : e.actor }),
      h('td', { text: e.action }), h('td', { class: 'small mono', text: e.details ? JSON.stringify(e.details).slice(0, 240) : '' })))))));
}

route();
