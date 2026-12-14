// Message builders. All variables are HTML-escaped; only server-built fragments are inserted raw.
// Links are HTTPS on the allow-listed origin only. Inline images are MIME CID attachments.
import fs from 'node:fs';
import path from 'node:path';
import { ROOT, settings, safeUrl } from '../config.ts';
import type { Attachment, Mail } from '../adapters/mail.ts';

export const esc = (s: any) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));
const LAYOUT = fs.readFileSync(path.join(ROOT, 'mail', 'layout.html'), 'utf8');

function fill(tpl: string, vars: Record<string, any>) {
  return tpl.replace(/\{\{\{(\w+)\}\}\}/g, (_, k) => vars[k] ?? '').replace(/\{\{(\w+)\}\}/g, (_, k) => esc(vars[k]));
}

function cidAsset(cid: string): Attachment {
  const file = settings.mail.cid[cid];
  const p = path.join(ROOT, 'mail', 'build', file);
  return { filename: file, content: fs.readFileSync(p), contentType: file.endsWith('.jpg') ? 'image/jpeg' : 'image/png', cid };
}

const p = (t: string) => `<p style="margin:0 0 14px;font-size:15px;line-height:1.75;">${t}</p>`;
const button = (href: string, label: string) =>
  `<table role="presentation" cellspacing="0" cellpadding="0" border="0" style="margin:22px 0 26px;"><tr><td style="background:#1F3A2E;border-radius:4px;">
   <a href="${esc(href)}" style="display:inline-block;padding:13px 26px;color:#FFFFFF;text-decoration:none;font-size:15px;font-weight:bold;">${esc(label)}</a></td></tr></table>`;

function signature(lang: 'he' | 'en', portraitCid: string) {
  const he = lang === 'he';
  // The portrait leads the reading direction: on the right in Hebrew (first cell of an RTL row), on the left in English;
  // the greeting sits beside it.
  const img = `<td style="padding-${he ? 'left' : 'right'}:14px;vertical-align:middle;"><img src="cid:${portraitCid}" width="62" height="77" alt="${esc(he ? 'סיוון מנחם' : 'Sivan Menahem')}" style="display:block;border:0;border-radius:4px;width:62px;height:77px;object-fit:cover;"></td>`;
  const txt = `<td dir="${he ? 'rtl' : 'ltr'}" style="text-align:${he ? 'right' : 'left'};vertical-align:middle;">
        ${he ? 'בברכה אישית,' : 'With personal regards,'}<br><strong>${he ? 'סיוון מנחם' : 'Sivan Menahem'}</strong><br>
        <span style="color:#555;">${he ? 'מנכ״ל קבוצת סיון השקעות' : 'CEO, Sivan Invest Group'}</span></td>`;
  return `<tr><td style="padding:4px 32px 26px;"><table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="border-top:1px solid #E7DFC9;"><tr>
  <td dir="${he ? 'rtl' : 'ltr'}" style="padding-top:18px;text-align:${he ? 'right' : 'left'};font-size:14px;line-height:1.6;">
    <table role="presentation" dir="${he ? 'rtl' : 'ltr'}" cellspacing="0" cellpadding="0" border="0" align="${he ? 'right' : 'left'}"><tr>
      ${img}
      ${txt}
    </tr></table></td></tr></table></td></tr>`;
}

function compose(o: { lang: 'he' | 'en'; subject: string; title: string; preheader: string; bodyHtml: string; portrait?: string; to: string[]; cc?: string[]; text: string; tag: string; key: string; extraAttachments?: Attachment[] }): Mail {
  const html = fill(LAYOUT, {
    lang: o.lang, dir: o.lang === 'he' ? 'rtl' : 'ltr', align: o.lang === 'he' ? 'right' : 'left', subject: o.subject, title: o.title, preheader: o.preheader,
    body_html: o.bodyHtml, signature_html: o.portrait ? signature(o.lang, o.portrait) : '',
  });
  const cids = ['harmony', 'sivan', 'sig', ...(o.portrait ? [o.portrait] : [])];
  return { to: o.to, cc: o.cc, subject: o.subject, html, text: o.text, tag: o.tag, idempotencyKey: o.key, attachments: [...cids.map(cidAsset), ...(o.extraAttachments || [])] };
}

// ---------------------------------------------------------------------------------------------
/** Internal review mail (Hebrew) with the field table and "open for review & edit" button. No personal images. */
export function reviewMail(o: { appId: string; rows: { key: string; label: string; value: string; section?: string }[]; trackLabel: string; key: string; to: string[]; clientName?: string; receipt?: string }) {
  const link = safeUrl(`/harmony-admin/#/applications/${o.appId}`); // random id only, login + permission required
  const review_table_html = `<table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="border-collapse:collapse;font-size:13px;margin:6px 0 4px;">
   <tr><th align="right" style="padding:7px 8px;background:#F5EFE3;border-bottom:1px solid #E7DFC9;">שדה</th><th align="right" style="padding:7px 8px;background:#F5EFE3;border-bottom:1px solid #E7DFC9;">מפתח</th><th align="right" style="padding:7px 8px;background:#F5EFE3;border-bottom:1px solid #E7DFC9;">ערך</th></tr>
   ${o.rows.map((r) => r.section ? `<tr><td colspan="3" style="padding:14px 8px 6px;font-weight:700;font-size:14px;color:#1d1d1b;border-bottom:2px solid #C9A961;">${esc(r.section)}</td></tr>` : `<tr><td style="padding:6px 8px;border-bottom:1px solid #EEE;color:#555;">${esc(r.label)}</td><td dir="ltr" style="padding:6px 8px;border-bottom:1px solid #EEE;font-family:monospace;color:#777;text-align:right;">${esc(r.key)}</td><td style="padding:6px 8px;border-bottom:1px solid #EEE;"><bdi>${esc(r.value)}</bdi></td></tr>`).join('')}
  </table>`;
  const body = p(`התקבלה בקשת הצטרפות חדשה ל־HARMONY${o.clientName ? ` מאת <strong>${esc(o.clientName)}</strong>` : ''}${o.receipt ? ` (אסמכתה <span dir="ltr">${esc(o.receipt)}</span>)` : ''}. הבקשה נשמרה ומחכה לבדיקה ולאישור שלך. ללקוח נשלח רק אישור קבלה.`) +
    p(`מסלול: <strong>${esc(o.trackLabel)}</strong>`) + button(link, 'פתיחה לעריכה, אישור ושליחה לחתימה') + review_table_html + button(link, 'פתיחה לעריכה, אישור ושליחה לחתימה') +
    p('<span style="font-size:12px;color:#777;">הקישור דורש כניסה עם הרשאת משתמש. פתיחת הקישור אינה מאשרת דבר.</span>');
  const text = ['התקבלה בקשת הצטרפות חדשה ל־HARMONY.', `מסלול: ${o.trackLabel}`, '', ...o.rows.map((r) => r.section ? `\n== ${r.section} ==` : `${r.label} (${r.key}): ${r.value}`), '', `פתח לבדיקה ועריכה: ${link}`, 'הקישור דורש כניסה. פתיחתו אינה מאשרת דבר.'].join('\n');
  return compose({ lang: 'he', subject: `בקשת הצטרפות חדשה לבדיקה${o.clientName ? ' · ' + o.clientName : ''} | HARMONY`, title: 'בקשה חדשה לבדיקה', preheader: 'בקשת הצטרפות חדשה ממתינה לבדיקה', bodyHtml: body, to: o.to, text, tag: 'review_mail', key: o.key });
}

/** Invitation to sign: client is the recipient, Sivan in visible CC. The link is OUR protected gateway (OTP), never the provider link. */
export function inviteMail(o: { lang: 'he' | 'en'; firstName: string; gatewayPath: string; to: string; cc: string[]; key: string; demo: boolean }) {
  const he = o.lang === 'he';
  const link = safeUrl(o.gatewayPath);
  const demo = o.demo ? p(`<span style="font-size:12px;color:#9a3b3b;">${he ? 'סביבת בדיקות · הדמו במייל אינו קישור חתימה פעיל.' : 'Staging · this demo is not an active signing link.'}</span>`) : '';
  const body = he
    ? p(`שלום ${esc(o.firstName)},`) + p('עברנו על פרטי הבקשה שלך. לפני החתימה, חשוב לבדוק את הפרטים האישיים ואת התנאים שסוכמו איתך. המסמך כולל שבעה עמודים בעברית ושבעה באנגלית. בכל עמוד יש לאשר את החתימה בנפרד.') +
      p('לפני הפתיחה יישלח אליך קוד אימות חד־פעמי למייל הזה, לשמירה על פרטיותך. אם נדרש תיקון, אפשר להשיב למייל הזה לפני החתימה ונעזור לך להשלים אותו.') + button(link, 'לעיון ולחתימה') + demo
    : p(`Hello ${esc(o.firstName)},`) + p('We have reviewed your application. Before signing, please check your personal details and the terms agreed with you. The document has seven pages in Hebrew and seven in English, and each page needs its own signature confirmation.') +
      p('Before it opens, we will send a one-time verification code to this email address to protect your privacy. If anything needs correcting, reply to this email before signing and we will help.') + button(link, 'Review and sign') + demo;
  const text = he
    ? `שלום ${o.firstName},\nהמסמך שלך מוכן לעיון ולחתימה (7 עמודים בעברית ו־7 באנגלית, אישור חתימה בכל עמוד).\nלפני הפתיחה יישלח קוד אימות חד־פעמי למייל הזה.\nלעיון ולחתימה: ${link}\n\nבברכה אישית,\nסיוון מנחם\nמנכ״ל קבוצת סיון השקעות`
    : `Hello ${o.firstName},\nYour document is ready for review and signature (7 pages in Hebrew, 7 in English; confirm your signature on each page).\nA one-time verification code will be sent to this email address before it opens.\nReview and sign: ${link}\n\nWith personal regards,\nSivan Menahem\nCEO, Sivan Invest Group`;
  return compose({ lang: o.lang, subject: he ? 'המסמך שלך מוכן לעיון | HARMONY' : 'Your document is ready for review | HARMONY', title: he ? 'המסמך שלך מוכן לעיון' : 'Your document is ready for review',
    preheader: he ? 'טופס HARMONY שלך מוכן לעיון ולחתימה' : 'Your HARMONY form is ready for review and signature', bodyHtml: body, portrait: 'portrait_invite', to: [o.to], cc: o.cc, text, tag: 'invite_email', key: o.key });
}

/** To Sivan only, when PowerDoc delivered the signing invitation itself (send_mode=provider). */
export function inviteNoticeMail(o: { appId: string; clientName: string; clientEmail: string; clientPhone: string; target: string; to: string[]; key: string }) {
  const link = safeUrl(`/harmony-admin/#/applications/${o.appId}`);
  const via = o.target === 'Phone' ? `ב־SMS למספר ${o.clientPhone}` : `במייל לכתובת ${o.clientEmail}`;
  const body = p(`בקשת החתימה של <b>${esc(o.clientName)}</b> נשלחה ללקוח ישירות ממערכת PowerDoc, ${esc(via)}.`) +
    p('כשהלקוח יסיים לחתום על כל 14 העמודים, המסמך החתום יישמר במערכת ותקבל עדכון במייל.') + button(link, 'פתיחת הבקשה בממשק הניהול');
  const text = `בקשת החתימה של ${o.clientName} נשלחה ללקוח ישירות ממערכת PowerDoc, ${via}.\nפתיחת הבקשה: ${link}`;
  return compose({ lang: 'he', subject: `נשלחה בקשת חתימה ל${o.clientName} | HARMONY`, title: 'נשלחה בקשת חתימה', preheader: `PowerDoc שלחה ל${o.clientName} את המסמך לחתימה`,
    bodyHtml: body, to: o.to, text, tag: 'invite_notice', key: o.key });
}

/** Thank-you to the client only. Verified access to the signed copy; no claim that money was received. */
export function thanksMail(o: { lang: 'he' | 'en'; firstName: string; gatewayPath: string; to: string; key: string; pdf?: { name: string; content: Buffer } }) {
  const he = o.lang === 'he';
  const link = safeUrl(o.gatewayPath);
  const body = he
    ? p(`שלום ${esc(o.firstName)},`) + p('קיבלנו את טופס ההצטרפות החתום שלך ל־HARMONY. תודה שבחרת בנו ללוות אותך בתהליך ההשקעה.') +
      p(o.pdf ? 'העותק החתום מצורף למייל הזה. כדאי לשמור אותו יחד עם מסמכי ההשקעה שלך. אפשר להוריד אותו שוב גם בקישור למטה, לאחר אימות קצר.' : 'עותק חתום מחכה לך בקישור למטה, לאחר אימות קצר. כדאי לשמור אותו יחד עם מסמכי ההשקעה שלך.') + button(link, 'לקבלת העותק החתום') +
      p('אם יש לך שאלה על המסמך או על הצעד הבא, אפשר פשוט להשיב למייל הזה. הצוות שלי ואני כאן בשבילך לאורך כל הדרך.')
    : p(`Hello ${esc(o.firstName)},`) + p('We have received your signed HARMONY application. Thank you for choosing us to accompany your investment journey.') +
      p(o.pdf ? 'Your signed copy is attached to this email. Please keep it with your investment documents. You can also download it again at the link below after a short verification.' : 'Your signed copy is waiting at the link below after a short verification. Please keep it with your investment documents.') + button(link, 'Get your signed copy') +
      p('If you have any question about the document or the next step, simply reply to this email. My team and I are here for you all the way.');
  const text = he
    ? `שלום ${o.firstName},\nקיבלנו את טופס ההצטרפות החתום שלך ל־HARMONY. תודה על האמון.\nלקבלת העותק החתום (לאחר אימות): ${link}\n\nבברכה אישית,\nסיוון מנחם`
    : `Hello ${o.firstName},\nWe have received your signed HARMONY application. Thank you for your trust.\nYour signed copy (after verification): ${link}\n\nWith personal regards,\nSivan Menahem`;
  return compose({ lang: o.lang, subject: he ? `תודה על האמון, ${o.firstName} | HARMONY` : `Thank you for your trust, ${o.firstName} | HARMONY`, title: he ? `תודה על האמון, ${o.firstName}` : `Thank you for your trust, ${o.firstName}`,
    preheader: he ? 'קיבלנו את הטופס החתום שלך' : 'We received your signed form', bodyHtml: body, portrait: 'portrait_thanks', to: [o.to], text, tag: 'client_thanks', key: o.key,
    extraAttachments: o.pdf ? [{ filename: o.pdf.name, content: o.pdf.content, contentType: 'application/pdf' }] : [] });
}

/** To the client right after submission: confirmation + non-sensitive summary (no ID, passport or bank details). */
export function receiptMail(o: { lang: 'he' | 'en'; firstName: string; receipt: string; project: string; track: string; amount: string; submittedIL: string; to: string; key: string }) {
  const he = o.lang === 'he';
  const row = (k: string, v: string) => `<tr><td style="padding:6px 0;color:#666;width:42%;">${esc(k)}</td><td style="padding:6px 0;"><bdi>${esc(v)}</bdi></td></tr>`;
  const table = `<table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="font-size:14px;margin:4px 0 16px;border-top:1px solid #E7DFC9;border-bottom:1px solid #E7DFC9;">
    ${he ? row('מספר אסמכתה', o.receipt) + row('פרויקט', o.project) + row('מסלול', o.track) + row('סכום', o.amount) + row('תאריך הגשה', o.submittedIL)
         : row('Reference', o.receipt) + row('Project', o.project) + row('Track', o.track) + row('Amount', o.amount) + row('Submitted', o.submittedIL)}</table>`;
  const body = he
    ? p(`שלום ${esc(o.firstName)},`) + p('קיבלנו את טופס ההצטרפות שלך ל־HARMONY. תודה.') + table +
      p('הצוות שלנו יבדוק את הפרטים. לאחר הבדיקה והאישור יישלח אליך קישור מאובטח לחתימה דיגיטלית על מסמך ההצטרפות.') +
      p('<span style="font-size:12px;color:#777;">הגשת הטופס אינה מהווה הסכם, קבלת כספים או תחילת השקעה. מטעמי אבטחה, פרטי הזיהוי והבנק אינם נשלחים במייל.</span>')
    : p(`Hello ${esc(o.firstName)},`) + p('We have received your HARMONY application form. Thank you.') + table +
      p('Our team will review your details. After review and approval you will receive a secure link to sign the application digitally.') +
      p('<span style="font-size:12px;color:#777;">Submitting the form is not an agreement, a receipt of funds or the start of an investment. For security, ID and bank details are not sent by email.</span>');
  const text = he
    ? `שלום ${o.firstName},\nקיבלנו את טופס ההצטרפות שלך ל־HARMONY.\nאסמכתה: ${o.receipt}\nפרויקט: ${o.project}\nמסלול: ${o.track}\nסכום: ${o.amount}\nתאריך הגשה: ${o.submittedIL}\n\nלאחר בדיקה ואישור יישלח אליך קישור מאובטח לחתימה.\n\nבברכה אישית,\nסיוון מנחם`
    : `Hello ${o.firstName},\nWe have received your HARMONY application.\nReference: ${o.receipt}\nProject: ${o.project}\nTrack: ${o.track}\nAmount: ${o.amount}\nSubmitted: ${o.submittedIL}\n\nAfter review and approval you will receive a secure signing link.\n\nWith personal regards,\nSivan Menahem`;
  return compose({ lang: o.lang, subject: he ? `קיבלנו את הטופס שלך · ${o.receipt} | HARMONY` : `We received your form · ${o.receipt} | HARMONY`, title: he ? 'הטופס התקבל' : 'Form received',
    preheader: he ? 'טופס ההצטרפות התקבל ונמצא בבדיקה' : 'Your application was received and is under review', bodyHtml: body, portrait: 'portrait_thanks', to: [o.to], text, tag: 'client_receipt', key: o.key });
}

/** Sivan only: signed original attached (or explicit blocker + secure link fallback). No personal images. */
export function signedAdminMail(o: { appId: string; clientName: string; pdf?: { name: string; content: Buffer }; sha256: string; fallbackPath?: string; to: string[]; key: string }) {
  const admin = safeUrl(`/harmony-admin/#/applications/${o.appId}`);
  const attachLine = o.pdf
    ? p('הקובץ החתום המקורי מצורף למייל הזה כפי שהתקבל מספק החתימה, ללא שינוי.')
    : p(`<strong>חסם:</strong> לא ניתן לאבטח קובץ מצורף בערוץ הדואר הנוכחי. במקום הצירוף, העותק החתום זמין בקישור מאובטח הדורש כניסה: <a href="${esc(safeUrl(o.fallbackPath!))}">לעותק החתום</a>. הקישור אינו מחליף את דרישת הצירוף.`);
  const body = p(`הלקוח <strong>${esc(o.clientName)}</strong> השלים את החתימה על כל 14 העמודים, והחתימה אומתה מול הספק.`) + attachLine +
    p(`<span dir="ltr" style="font-family:monospace;font-size:12px;color:#555;">SHA-256: ${esc(o.sha256)}</span>`) + button(admin, 'פתח את הבקשה בממשק הניהול') +
    p('<span style="font-size:12px;color:#777;">הודעה זו אינה מעידה על קבלת כספים או על תחילת ההשקעה.</span>');
  const text = `הלקוח ${o.clientName} השלים חתימה (14/14) ואומת מול הספק.\n${o.pdf ? 'הקובץ החתום המקורי מצורף.' : 'חסם: אין צירוף מאובטח. העותק בקישור מאובטח: ' + safeUrl(o.fallbackPath!)}\nSHA-256: ${o.sha256}\n${admin}`;
  return compose({ lang: 'he', subject: 'הלקוח השלים חתימה | HARMONY', title: 'הלקוח השלים חתימה', preheader: 'מסמך HARMONY חתום ומאומת', bodyHtml: body, to: o.to, text, tag: 'signed_admin_mail', key: o.key,
    extraAttachments: o.pdf ? [{ filename: o.pdf.name, content: o.pdf.content, contentType: 'application/pdf' }] : [] });
}

/** Contact verification code (client-initiated in the form). */
export function codeMail(o: { lang: 'he' | 'en'; code: string; to: string; key: string }) {
  const he = o.lang === 'he';
  const body = p(he ? 'קוד האימות שלך ל־HARMONY:' : 'Your HARMONY verification code:') + `<p dir="ltr" style="font-size:28px;letter-spacing:6px;font-weight:bold;color:#1F3A2E;margin:6px 0 18px;">${esc(o.code)}</p>` +
    p(he ? 'הקוד תקף ל־10 דקות. אם לא ביקשת אותו, אפשר להתעלם מהמייל.' : 'The code is valid for 10 minutes. If you did not request it, ignore this email.');
  return compose({ lang: o.lang, subject: he ? 'קוד אימות | HARMONY' : 'Verification code | HARMONY', title: he ? 'קוד אימות' : 'Verification code', preheader: '', bodyHtml: body, to: [o.to],
    text: `${o.code}`, tag: 'contact_code', key: o.key });
}
