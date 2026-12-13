// MOCK provider signing screen (staging only). Shows 0/14 counter, missing pages, explicit click per
// page, admin corrections to re-confirm, mandatory final_confirmation. Mobile friendly.
import type { FastifyInstance } from 'fastify';
import fs from 'node:fs';
import { cfg } from '../config.ts';
import { findByLink, mockSignPage, mockComplete, mockDecline, pagePng } from '../adapters/mockProvider.ts';
import { one } from '../lib/db.ts';
import { decrypt } from '../lib/crypto.ts';
import { esc } from '../lib/mailer.ts';
import { FIELDS } from '../lib/mapping.ts';

export default async function mockRoutes(app: FastifyInstance) {
  if (!cfg.allowMock || cfg.production) return;

  async function corrections(ref: string, lang: string) {
    const env = await one('SELECT * FROM envelopes WHERE id::text=$1', [ref]);
    if (!env) return [];
    const appr = await one('SELECT snapshot_enc FROM approvals WHERE id=$1', [env.approval_id]);
    const d = decrypt(appr.snapshot_enc).data;
    return (d._reconfirm || []).map((k: string) => FIELDS[k]?.labels?.[lang] || k);
  }

  app.get('/harmony-api/mock-provider/s/:token', async (req: any, reply) => {
    const e = findByLink(req.params.token);
    if (!e) return reply.code(410).type('text/html').send('<p>Link expired / הקישור אינו בתוקף</p>');
    const he = e.client.lang === 'he';
    const fix = await corrections(e.ref, e.client.lang);
    const signed = new Set(e.actions.map((a) => a.page));
    const pages = Array.from({ length: 14 }, (_, i) => i + 1).map((n) => `
      <section class="pg" id="p${n}"><img src="/harmony-api/mock-provider/p/${n}?t=${esc(req.params.token)}" alt="page ${n}" loading="lazy">
      <div class="bar"><span>${he ? 'עמוד' : 'Page'} ${n}/14</span>
      <button data-p="${n}" class="${signed.has(n) ? 'done' : ''}">${signed.has(n) ? (he ? '✓ נחתם' : '✓ Signed') : (he ? 'החל את החתימה שלי בעמוד זה' : 'Apply my signature on this page')}</button></div></section>`).join('');
    reply.header('cache-control', 'no-store').header('content-security-policy', "default-src 'self'; img-src 'self'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; frame-ancestors 'none'");
    return reply.type('text/html').send(`<!DOCTYPE html><html lang="${he ? 'he' : 'en'}" dir="${he ? 'rtl' : 'ltr'}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>MOCK signing</title><style>
body{margin:0;font-family:system-ui,Arial;background:#EEF0F2;color:#1a1a1a}header{position:sticky;top:0;background:#1F3A2E;color:#fff;padding:12px 16px;z-index:2}
.mock{background:#9a3b3b;color:#fff;font-size:12px;padding:4px 16px}main{max-width:760px;margin:auto;padding:12px}
.pg{background:#fff;margin:14px 0;border-radius:6px;overflow:hidden;box-shadow:0 1px 6px rgba(0,0,0,.08)}.pg img{width:100%;display:block}
.bar{display:flex;justify-content:space-between;align-items:center;padding:10px 12px;border-top:1px solid #eee}
button{font:inherit;padding:10px 14px;border-radius:6px;border:1px solid #1F3A2E;background:#fff;color:#1F3A2E;cursor:pointer;min-height:44px}button.done{background:#1F3A2E;color:#fff}
#missing{font-size:13px;opacity:.9}.final{background:#fff;padding:16px;border-radius:6px;margin:16px 0}.fix{background:#FFF7E0;border:1px solid #E7C66A;padding:12px;border-radius:6px}
</style></head><body><div class="mock">MOCK PROVIDER · ${he ? 'סביבת בדיקות, אין זו חתימה אמיתית' : 'staging only, not a real signature'}</div>
<header><strong id="cnt">${signed.size}/14</strong> ${he ? 'עמודים נחתמו' : 'pages signed'} <div id="missing"></div></header><main>
${fix.length ? `<div class="fix"><strong>${he ? 'תיקונים בהצהרות לאישורך מחדש:' : 'Corrected declarations to re-confirm:'}</strong> ${fix.map(esc).join(', ')}</div>` : ''}
${pages}
<div class="final"><label><input type="checkbox" id="fc"> ${he ? 'קראתי את שני חלקי המסמך, אני מאשר/ת את ההצהרות והתיקונים, וחתמתי בכל 14 העמודים בעצמי.' : 'I read both language sections, confirm the declarations and corrections, and personally signed all 14 pages.'}</label>
<p><button id="done">${he ? 'סיום וחתימה סופית' : 'Finish and sign'}</button> <button id="decline">${he ? 'סירוב' : 'Decline'}</button></p><p id="msg"></p></div></main>
<script>
const T=${JSON.stringify(req.params.token)};const he=${he};
function miss(){const m=[...document.querySelectorAll('button[data-p]:not(.done)')].map(b=>b.dataset.p);document.getElementById('missing').textContent=m.length?(he?'חסרים: ':'Missing: ')+m.join(', '):'';document.getElementById('cnt').textContent=(14-m.length)+'/14'}
document.querySelectorAll('button[data-p]').forEach(b=>b.onclick=async()=>{if(b.classList.contains('done'))return;const r=await fetch('/harmony-api/mock-provider/s/'+T+'/sign',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({page:+b.dataset.p})});if(r.ok){b.classList.add('done');b.textContent=he?'✓ נחתם':'✓ Signed';miss()}});
document.getElementById('done').onclick=async()=>{const r=await fetch('/harmony-api/mock-provider/s/'+T+'/complete',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({final_confirmation:document.getElementById('fc').checked})});const j=await r.json();if(r.ok){location.href=j.redirect}else{document.getElementById('msg').textContent=j.error}};
document.getElementById('decline').onclick=async()=>{await fetch('/harmony-api/mock-provider/s/'+T+'/decline',{method:'POST'});document.getElementById('msg').textContent=he?'הסירוב נרשם.':'Declined.'};
miss();
</script></body></html>`);
  });

  app.get('/harmony-api/mock-provider/p/:n', async (req: any, reply) => {
    const e = findByLink(String(req.query.t || ''));
    const n = parseInt(req.params.n, 10);
    if (!e || !(n >= 1 && n <= 14)) return reply.code(404).send();
    reply.header('cache-control', 'no-store');
    return reply.type('image/png').send(fs.readFileSync(pagePng(e, n)));
  });

  app.post('/harmony-api/mock-provider/s/:token/sign', async (req: any, reply) => {
    const e = findByLink(req.params.token);
    if (!e) return reply.code(410).send({ error: 'expired' });
    try { return { signed: await mockSignPage(e, +req.body?.page) }; } catch (x: any) { return reply.code(409).send({ error: x.message }); }
  });

  app.post('/harmony-api/mock-provider/s/:token/complete', async (req: any, reply) => {
    const e = findByLink(req.params.token);
    if (!e) return reply.code(410).send({ error: 'expired' });
    try {
      // test-only clock override (to exercise midnight in Asia/Jerusalem); ignored unless HARMONY_TEST_CLOCK=1
      const now = cfg.testClock && req.headers['x-test-now'] ? new Date(String(req.headers['x-test-now'])) : new Date();
      await mockComplete(e, req.body?.final_confirmation === true, now);
      return { ok: true, redirect: e.returnUrl };
    } catch (x: any) { return reply.code(409).send({ error: x.message }); }
  });

  app.post('/harmony-api/mock-provider/s/:token/decline', async (req: any, reply) => {
    const e = findByLink(req.params.token);
    if (!e) return reply.code(410).send({ error: 'expired' });
    await mockDecline(e);
    return { ok: true };
  });
}
