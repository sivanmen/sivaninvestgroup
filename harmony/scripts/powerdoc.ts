// PowerDoc operator tool (documented routes only; never prints keys or tokens).
// Usage (on the server, with HARMONY_ENV_FILE / PRIVATE_DIR set):
//   node scripts/powerdoc.ts check                       GET /api/v1/common/forms (folders + form ids)
//   node scripts/powerdoc.ts structure <signedFormId>    pages/areas summary of a template
//   node scripts/powerdoc.ts events <signedFormId>       GET /api/v1/event/list?signedFormId=
//   node scripts/powerdoc.ts register <signedFormId>     POST /api/v1/event (signedWithToken, Opened, ReOpened, Blocked)
//   node scripts/powerdoc.ts probe-link <envelopeId>     one-time send of that envelope's issued PDF with target=Link,
//                                                        allowSend=false (PowerDoc sends nothing), prints submission id + link
//   node scripts/powerdoc.ts channel-test <target> <05..> <pdf>  owner-approved delivery test to the owner's own mobile
//   node scripts/powerdoc.ts block <submissionId>        PUT /api/v1/submission/block/{id}
import { cfg } from '../src/config.ts';
import { pool, one } from '../src/lib/db.ts';
import { readFile } from '../src/lib/storage.ts';
import { PowerDocAdapter, percentPosition, areaLabel } from '../src/adapters/signature.ts';

const pd = new PowerDocAdapter();
const [cmd, arg] = process.argv.slice(2);
const callback = `${cfg.publicBase}/harmony-api/webhooks/signature`;

async function main() {
  switch (cmd) {
    case 'check': {
      const j = await pd.check();
      for (const g of j.signedForms || []) { console.log('#', g.name); for (const f of g.signedForms || []) console.log('  ', f.id, f.name); }
      return;
    }
    case 'structure': {
      const j = await pd.call('GET', `/api/v1/submission/${encodeURIComponent(arg)}`);
      for (const p of j.submission?.pages || []) for (const a of p.areas || []) console.log(p.id, a.id, a.type, a.displayName, JSON.stringify(a.position), a.must);
      return;
    }
    case 'events': {
      const j = await pd.call('GET', `/api/v1/event/list?signedFormId=${encodeURIComponent(arg || '')}`);
      for (const e of j.eventListeners || []) console.log(e.event, e.provider, e.callback?.contact || e.callBack?.contact || '', e.isActive === false ? 'inactive' : 'active');
      if (!(j.eventListeners || []).length) console.log('no listeners');
      return;
    }
    case 'register': {
      if (!cfg.powerdoc.callbackToken) throw new Error('POWERDOC_CALLBACK_TOKEN missing');
      const cb = { contact: callback, token: cfg.powerdoc.callbackToken, returnDataType: 'Signature,Date', returnAuditType: 'All', returnMask: '' };
      const events = ['signedWithToken', 'Opened', 'ReOpened', 'Blocked'].map((event) => ({ event, provider: 'API', callback: cb, callBack: cb }));
      const j = await pd.call('POST', '/api/v1/event', { signedFormId: arg, events });
      for (const r of j.result || []) console.log(r.event, r.error, r.errorMessage || '', r.eventToken ? 'token:set' : '');
      return;
    }
    case 'probe-link': {
      const env = await one('SELECT * FROM envelopes WHERE id=$1', [arg]);
      if (!env) throw new Error('no envelope');
      const doc = await one("SELECT * FROM documents WHERE application_id=$1 AND revision=$2 AND kind='issued' ORDER BY created_at DESC LIMIT 1", [env.application_id, env.revision]);
      const anchors = (typeof env.anchors === 'string' ? JSON.parse(env.anchors) : env.anchors).filter((a: any) => a.type === 'Signature');
      const pages: any[] = []; let id = 10000;
      for (const a of anchors) {
        let pg = pages.find((x) => x.id === a.page - 1); if (!pg) { pg = { id: a.page - 1, areas: [] }; pages.push(pg); }
        pg.areas.push({ id: id++, displayName: areaLabel(a, 'he'), value: null, type: 'Signature', must: true, forAccountOnly: false, description: `חתימה · עמוד ${a.page} מתוך 14`, position: percentPosition(a), priority: a.page });
      }
      const submission = { clientName: 'HARMONY probe (test)', externalID: 'probe-' + env.id.slice(0, 8), target: 'Link', allowSend: false, emailNotification: 'None',
        language: 'he', isSaveDisplay: true, isActive: true, pages };
      const j = await pd.call('POST', '/api/v1/submission/onetime/send', { submission, extension: 'PDF', contentBase64: readFile(doc.storage_path).toString('base64') });
      console.log('submissionId', j.submissionId); console.log('link', j.result); console.log('areas', anchors.length);
      return;
    }
    case 'channel-test': {
      // Owner-approved delivery test: one-page test PDF, one optional signature box, sent by PowerDoc itself.
      // Documented targets: "Phone" (SMS) and "Email". Any other value is an undocumented probe and is reported as such.
      const [, target, phone, pdfPath] = process.argv.slice(2);
      if (!target || !/^05\d{8}$/.test(phone || '') || !pdfPath) throw new Error('usage: channel-test <target> <05XXXXXXXX> <pdf>');
      const { readFileSync } = await import('node:fs');
      const documented = ['Phone', 'Email'].includes(target);
      const submission = { clientName: 'סיוון - בדיקת ערוץ HARMONY', phone, target, allowSend: true, emailNotification: 'None',
        message: 'בדיקת ערוץ שליחה של מערכת HARMONY - אין צורך לחתום. המסמך יבוטל.', language: 'he', isSaveDisplay: true, isActive: true,
        pages: [{ id: 0, areas: [{ id: 10000, displayName: 'בדיקה', value: null, type: 'Signature', must: false, forAccountOnly: false,
          description: '', position: { width: 25, height: 6, top: 40, left: 60 }, priority: 1 }] }] };
      console.log('target', target, documented ? '(documented)' : '(UNDOCUMENTED probe)');
      try {
        const j = await pd.call('POST', '/api/v1/submission/onetime/send', { submission, extension: 'PDF', contentBase64: readFileSync(pdfPath).toString('base64') });
        console.log('accepted submissionId', j.submissionId, 'link', j.result ? 'returned' : 'none');
      } catch (e: any) { console.log('rejected', String(e.message).slice(0, 300)); }
      return;
    }
    case 'block': { await pd.revoke(arg); console.log('blocked', arg); return; }
    default: console.error('usage: node scripts/powerdoc.ts check|structure|events|register|probe-link|channel-test|block [arg]'); process.exitCode = 2;
  }
}
try { await main(); } catch (e: any) { console.error('ERROR', String(e.message).slice(0, 300)); process.exitCode = 1; }
finally { await pool.end(); }
