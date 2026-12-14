// Protected gateway for links sent by mail/WhatsApp. Opening the page consumes nothing (safe for
// link scanners). The provider signing link / the signed copy is revealed only after a one-time
// code sent to the client's own email (or verified mobile when WhatsApp is live). The token is read from the URL fragment (#t=...),
// which browsers never send to servers or in Referer headers.
const API = '/harmony-api/gateway/';
const $ = (s) => document.querySelector(s);
const token = new URLSearchParams(location.hash.slice(1)).get('t') || '';
history.replaceState(null, '', location.pathname);   // remove the token from the address bar
let info = null, lang = 'he', demo = '';
const T = {
  he: { sign: 'המסמך שלך מוכן לחתימה', copy: 'העותק החתום שלך', intro: (p, ch) => `לשמירה על פרטיותך נשלח קוד חד־פעמי ${ch === 'email' ? 'למייל' : 'לנייד'} ${p}.`, send: 'שליחת קוד', code: 'קוד בן 6 ספרות', go: 'כניסה',
    demo: (c) => `סביבת בדיקות · קוד הדגמה: ${c}`, expired: 'הקישור אינו בתוקף. לקבלת קישור חדש פנו אלינו.', bad: 'הקוד שגוי. נסו שוב.', codeExp: 'הקוד פג תוקף. בקשו קוד חדש.',
    closed: 'המסמך כבר אינו פתוח לחתימה.', unverified: 'הנייד שלך עדיין לא אומת. צוות SivanInvest ייצור איתך קשר.', rate: 'יותר מדי ניסיונות. נסו שוב בעוד כמה דקות.', err: 'משהו השתבש. נסו שוב.',
    dl: 'ההורדה מתחילה…', foot: 'הקישור אישי ואין להעבירו. SivanInvest לעולם לא תבקש סיסמה או פרטי תשלום בהודעה.' },
  en: { sign: 'Your document is ready to sign', copy: 'Your signed copy', intro: (p) => `To protect your privacy we will send a one-time code to ${p}.`, send: 'Send code', code: '6-digit code', go: 'Continue',
    demo: (c) => `Staging · demo code: ${c}`, expired: 'This link is no longer valid. Contact us for a new one.', bad: 'Incorrect code. Try again.', codeExp: 'The code expired. Request a new one.',
    closed: 'The document is no longer open for signature.', unverified: 'Your mobile has not been verified yet. The SivanInvest team will contact you.', rate: 'Too many attempts. Try again in a few minutes.', err: 'Something went wrong. Try again.',
    dl: 'Your download is starting…', foot: 'This link is personal; please do not forward it. SivanInvest will never ask for a password or payment details by message.' },
};
const t = () => T[lang];
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text) e.textContent = text; return e; };

function setLang(l) { lang = l === 'en' ? 'en' : 'he'; document.documentElement.lang = lang; document.documentElement.dir = lang === 'he' ? 'rtl' : 'ltr'; $('#foot').textContent = t().foot; }
function msg(text) { const c = el('div', 'card done step'); c.append(el('h1', '', text)); $('#app').replaceChildren(c); }

async function call(path, body) {
  try { const r = await fetch(API + encodeURIComponent(token) + path, { method: body ? 'POST' : 'GET', headers: body ? { 'content-type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined, credentials: 'omit' });
    return { ok: r.ok, status: r.status, body: await r.json().catch(() => ({})) }; } catch { return { ok: false, status: 0, body: {} }; }
}

function view(state = {}) {
  const c = el('div', 'card step');
  c.append(el('p', 'eyebrow', 'HARMONY Trust Fund'), el('h1', '', info.purpose === 'sign' ? t().sign : t().copy), el('p', 'sub', t().intro(info.phone_hint, info.channel)));
  if (state.error) { const a = el('div', 'alert alert-err', state.error); a.setAttribute('role', 'alert'); c.append(a); }
  if (demo) c.append(el('div', 'alert alert-info', t().demo(demo)));
  if (!state.sent) {
    const b = el('button', 'btn btn-primary', t().send); b.type = 'button'; b.onclick = send; c.append(b);
  } else {
    const f = el('div', 'f'); const l = el('label', '', t().code); l.htmlFor = 'code';
    const i = el('input', 'ltr'); i.id = 'code'; i.inputMode = 'numeric'; i.autocomplete = 'one-time-code'; i.maxLength = 6; i.dir = 'ltr';
    const row = el('div', 'inline'); const b = el('button', 'btn btn-primary', t().go); b.type = 'button'; b.onclick = () => verify(i.value);
    i.addEventListener('keydown', (e) => { if (e.key === 'Enter') verify(i.value); });
    row.append(i, b); f.append(l, row); c.append(f);
    const again = el('button', 'btn btn-ghost', t().send); again.type = 'button'; again.onclick = send; c.append(el('div', 'nav'), again);
    setTimeout(() => i.focus(), 50);
  }
  $('#app').replaceChildren(c);
}
const errFor = (r) => r.status === 429 ? t().rate : r.body.error === 'code_invalid' ? t().bad : r.body.error === 'code_expired' ? t().codeExp : r.body.error === 'envelope_closed' ? t().closed : r.status === 410 ? t().expired : t().err;
async function send() { const r = await call('/otp', {}); if (r.ok) { demo = r.body.demo_code || ''; view({ sent: true }); } else if (r.body.error === 'phone_not_verified') msg(t().unverified); else view({ error: errFor(r) }); }
async function verify(code) {
  const r = await call('/verify', { code: String(code || '').trim() });
  if (!r.ok) return view({ sent: true, error: errFor(r) });
  if (r.body.redirect) { location.replace(r.body.redirect); return; }
  if (r.body.download) { msg(t().dl); location.assign(r.body.download); }
}

(async () => {
  setLang((navigator.language || '').startsWith('en') ? 'en' : 'he');
  if (!token) return msg(t().expired);
  const r = await call('', null);
  if (!r.ok) return msg(r.status === 429 ? t().rate : t().expired);
  info = r.body; setLang(info.lang);
  if (!info.phone_verified) return msg(t().unverified);
  view();
})();
