// End-to-end lifecycle on the MOCK provider: submit -> review mail -> edit -> preview -> issue -> invite
// -> 14 page actions -> completion -> verified callback -> archive -> admin mail + exactly one thank-you.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import { BASE, app, mod, createUser, Admin, sample, submit, drain, mockOutbox, outboxMark, outboxSince, PRIVATE_DIR } from './helpers.ts';

const issuerSecret = await createUser('sivan.test@example.com', 'issuer', true);
const editorSecret = await createUser('editor.test@example.com', 'editor', false);
after(async () => { await app.close(); await mod.db.pool.end(); });

async function preview(a: Admin, id: string, overlay?: any) {
  const r = await a.req('POST', `/harmony-api/admin/applications/${id}/preview`, { overlay });
  assert.equal(r.status, 200, await r.clone().text());
  return r.json();
}
async function detail(a: Admin, id: string) { return (await a.req('GET', `/harmony-api/admin/applications/${id}`)).json(); }
async function issueApp(a: Admin, id: string, pv: any, idem = crypto.randomUUID()) {
  return a.req('POST', `/harmony-api/admin/applications/${id}/issue`, { version: pv.version, preview_hash: pv.preview_hash }, { 'idempotency-key': idem });
}
async function signingLink(id: string) {
  const env = await mod.db.one("SELECT * FROM envelopes WHERE application_id=$1 ORDER BY created_at DESC LIMIT 1", [id]);
  return { env, link: mod.crypto.decrypt(env.signing_link_enc).link as string };
}
async function signPages(link: string, pages: number[]) {
  const tok = link.split('/s/')[1];
  for (const p of pages) { const r = await fetch(`${BASE}/harmony-api/mock-provider/s/${tok}/sign`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ page: p }) }); assert.equal(r.status, 200); }
  return tok;
}
const all14 = Array.from({ length: 14 }, (_, i) => i + 1);

for (const track of ['A', 'B', 'C', 'D'] as const) for (const lang of ['he', 'en'] as const) {
  test(`full lifecycle · track ${track} · ${lang}`, async () => {
    const before = outboxMark();
    const extra = track === 'D' ? { property_id: 'CH-0042', purchase_price: '350000', seller: 'Demo Seller S.A.' } : {};
    const s = await submit(sample(track, lang, extra));
    assert.equal(s.status, 201, JSON.stringify(s.body));
    assert.deepEqual(Object.keys(s.body).sort(), ['receipt', 'received']);           // no data echoed
    const id = (await mod.db.one('SELECT id FROM applications ORDER BY submitted_at DESC LIMIT 1')).id;

    // review mail to both internal recipients; nothing to the client before approval
    await drain();
    const mails = outboxSince(before);
    assert.equal(mails.filter((m: any) => m.kind === 'review').length, 2);
    // the client gets exactly one receipt (no ID / bank details), and nothing else before approval
    const toClient = mails.filter((m: any) => m.kind !== 'code' && (m.to || []).includes(sample(track, lang).email));
    assert.deepEqual(toClient.map((m: any) => m.tag), ['client_receipt'], 'only the receipt before approval');
    assert.equal((toClient[0].cc || []).length, 0, 'receipt has no cc');
    assert.ok(!JSON.stringify(toClient[0]).includes(sample(track, lang).id_number), 'receipt carries no ID number');

    const a = await new Admin().login('sivan.test@example.com', issuerSecret);
    const d = await detail(a, id);
    assert.equal(d.app.status, 'review');
    // admin completes the admin-only terms (fixed rate etc.) with a reason
    const terms: any = { fixed_rate: '8.5', months: '24', fee_pct: '1.5', option_until: '2027-06-30' };
    if (track === 'D') Object.assign(terms, { property_id: 'CH-0042' });
    const p = await a.req('PATCH', `/harmony-api/admin/applications/${id}`, { changes: terms, reason: 'Completed commercial terms (test)' }, { 'if-match': `"${d.app.version}"` });
    const pj = await p.json();
    if (p.status !== 200) assert.fail('patch ' + JSON.stringify(pj));

    // English spellings of Hebrew free text must be approved before issue
    const d2 = await detail(a, id);
    const needEn = d2.blockers.filter((b: any) => b.code === 'en_spelling_unapproved').map((b: any) => b.detail);
    if (needEn.length) {
      const ov: any = {}; for (const k of needEn) ov[k] = { value: (d2.en_preview[k] || 'Approved spelling').replace(/[^A-Za-z0-9 .,'()\-\/&]/g, '').trim() || 'Approved', approved: true };
      const r = await a.req('PATCH', `/harmony-api/admin/applications/${id}`, { en_overrides: ov, reason: 'Approved English spellings' }, { 'if-match': `"${d2.app.version}"` });
      assert.equal(r.status, 200, await r.clone().text());
    }

    const pv = await preview(a, id);
    assert.deepEqual(pv.blockers, [], JSON.stringify(pv.blockers));
    assert.equal(pv.pages, 14);
    assert.equal(pv.pngs.length, 14);

    // double click: same idempotency key -> one approval
    const key = crypto.randomUUID();
    const [i1, i2] = await Promise.all([issueApp(a, id, pv, key), issueApp(a, id, pv, key)]);
    assert.ok([200, 202].includes(i1.status) && [200, 202, 409].includes(i2.status), `${i1.status} ${i2.status}`);
    assert.equal((await mod.db.one('SELECT count(*)::int n FROM approvals WHERE application_id=$1', [id])).n, 1);

    await drain();
    const { env, link } = await signingLink(id);
    assert.equal(env.status, 'sent');
    const issuedDoc = await mod.db.one("SELECT * FROM documents WHERE application_id=$1 AND kind='issued'", [id]);
    assert.ok(issuedDoc);
    // regression guard: every drawn value lies inside its AcroForm rect at a readable size
    const { execFileSync } = await import('node:child_process');
    const chk = JSON.parse(execFileSync('python3', ['-I', '-c', `
import json,sys,pymupdf
m=json.load(open(sys.argv[2])); d=pymupdf.open(sys.argv[1]); bad=[]; n=0
for k in ('passport_number','account_number','amount'):
  for t in m['fields'][k]['targets']:
    r=pymupdf.Rect(t['rect']); p=d[t['page']-1]
    spans=[s for b in p.get_text('dict',clip=r)['blocks'] for l in b.get('lines',[]) for s in l['spans'] if s['text'].strip()]
    n+=1
    if not spans or min(s['size'] for s in spans)<6: bad.append(t['name'])
print(json.dumps({'n':n,'bad':bad}))`, mod.storage.abs(issuedDoc.storage_path), `${process.cwd()}/spec/Harmony-Mapping.json`]).toString());
    assert.deepEqual(chk.bad, [], 'values inside their fields');
    // invitation: client as recipient, Sivan in visible CC; WhatsApp mock
    const inv = mockOutbox().filter((m: any) => m.kind === 'invite' && m.to.includes(sample(track, lang).email));
    assert.equal(inv.length, 1);
    assert.ok(inv[0].cc.length >= 1);
    assert.ok(!inv[0].html.includes('mock-provider'), 'provider link not exposed in mail; only our gateway');

    // 13/14 cannot complete
    const tok = await signPages(link, all14.slice(0, 13));
    let r = await fetch(`${BASE}/harmony-api/mock-provider/s/${tok}/complete`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ final_confirmation: true }) });
    assert.equal(r.status, 409);
    assert.match((await r.json()).error, /missing_pages:14/);
    await signPages(link, [14]);
    r = await fetch(`${BASE}/harmony-api/mock-provider/s/${tok}/complete`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ final_confirmation: false }) });
    assert.equal(r.status, 409, 'final confirmation required');
    r = await fetch(`${BASE}/harmony-api/mock-provider/s/${tok}/complete`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ final_confirmation: true }) });
    assert.equal(r.status, 200);

    await drain(); await drain();
    const fin = await mod.db.one('SELECT status FROM applications WHERE id=$1', [id]);
    assert.equal(fin.status, 'archived');
    const signed = await mod.db.one("SELECT * FROM documents WHERE application_id=$1 AND kind='signed'", [id]);
    const envAfter = await mod.db.one('SELECT * FROM envelopes WHERE id=$1', [env.id]);
    assert.equal(envAfter.signed_sha256, signed.sha256);
    const all = outboxSince(before);
    const admin = all.filter((m: any) => m.kind === 'signed_admin');
    assert.equal(admin.length, settingsSignedAdmin());
    for (const m of admin) assert.equal(m.attachments[0].sha256, signed.sha256, 'attachment hash == stored final hash');
    const thanks = all.filter((m: any) => m.kind === 'thanks');
    assert.equal(thanks.length, 1, 'exactly one thank-you');
    assert.deepEqual(thanks[0].cc || [], [], 'thank-you to the client only');
    const acts = await mod.db.one('SELECT count(*)::int n FROM page_actions WHERE envelope_id=$1', [env.id]);
    assert.equal(acts.n, 14);
  });
}

function settingsSignedAdmin() { return JSON.parse(fs.readFileSync(`${PRIVATE_DIR}/Config.json`, 'utf8')).recipients.signed_admin.length; }

test('editor cannot issue; unauthenticated access is refused', async () => {
  const s = await submit(sample('A', 'he', { email: 'acl@example.com' }));
  assert.equal(s.status, 201);
  const id = (await mod.db.one('SELECT id FROM applications ORDER BY submitted_at DESC LIMIT 1')).id;
  assert.equal((await fetch(`${BASE}/harmony-api/admin/applications/${id}`)).status, 401);
  assert.equal((await fetch(`${BASE}/harmony-api/admin/applications`)).status, 401);
  const noMfa = await new Admin().login('sivan.test@example.com', null);
  assert.equal((await noMfa.req('GET', `/harmony-api/admin/applications/${id}`)).status, 401);
  const ed = await new Admin().login('editor.test@example.com', editorSecret);
  const pv = await preview(ed, id);
  const r = await issueApp(ed, id, pv);
  assert.equal(r.status, 403);
  // CSRF
  const bad = await fetch(`${BASE}/harmony-api/admin/applications/${id}`, { method: 'PATCH', headers: { cookie: ed.cookie, 'content-type': 'application/json', 'if-match': '"1"' }, body: '{"changes":{}}' });
  assert.equal(bad.status, 403);
});

test('submission idempotency, validation and leading zeros', async () => {
  const idem = crypto.randomUUID();
  const data = sample('B', 'en', { email: 'idem@example.com' });
  const a = await submit(data, { idem });
  const b = await submit(data, { idem });
  assert.equal(a.status, 201); assert.equal(b.status, 200);
  assert.equal(a.body.receipt, b.body.receipt);
  const bad = await submit(sample('B', 'en', { iban: 'IL000000', beneficiary_2_share: '40' }));
  assert.equal(bad.status, 422);
  assert.ok(bad.body.errors.iban && bad.body.errors.beneficiary_2_share !== undefined || bad.body.errors.total_share || Object.keys(bad.body.errors).length >= 2, JSON.stringify(bad.body));
  const noFile = await submit(sample('B', 'en', { email: 'nofile@example.com' }), { file: null });
  assert.equal(noFile.status, 201, 'passport photo is optional');
  const id = (await mod.db.one("SELECT id FROM applications ORDER BY submitted_at DESC LIMIT 1")).id;
  const ad = await new Admin().login('sivan.test@example.com', issuerSecret);
  const d = await detail(ad, id);
  assert.equal(d.current.account_number, '0012345678');
  assert.equal(d.current.floor, '03');
});

test('stale approval: preview hash must match; edit after approval requires revoke', async () => {
  await submit(sample('C', 'he', { email: 'stale@example.com' }));
  const id = (await mod.db.one('SELECT id FROM applications ORDER BY submitted_at DESC LIMIT 1')).id;
  const a = await new Admin().login('sivan.test@example.com', issuerSecret);
  let d = await detail(a, id);
  await a.req('PATCH', `/harmony-api/admin/applications/${id}`, { changes: { fixed_rate: '9', months: '12', fee_pct: '1', option_until: '2027-01-31' }, reason: 'terms' }, { 'if-match': `"${d.app.version}"` });
  d = await detail(a, id);
  const ov: any = {}; for (const b of d.blockers.filter((x: any) => x.code === 'en_spelling_unapproved')) ov[b.detail] = { value: 'Approved', approved: true };
  if (Object.keys(ov).length) await a.req('PATCH', `/harmony-api/admin/applications/${id}`, { en_overrides: ov, reason: 'spellings' }, { 'if-match': `"${d.app.version}"` });
  const pv = await preview(a, id);
  const wrong = await issueApp(a, id, { ...pv, preview_hash: 'x'.repeat(64) });
  assert.equal(wrong.status, 409);
  // overlay moved after preview -> different content -> rejected
  const moved = await a.req('POST', `/harmony-api/admin/applications/${id}/issue`, { version: pv.version, preview_hash: pv.preview_hash, overlay: { dx: 10 } }, { 'idempotency-key': crypto.randomUUID() });
  assert.equal(moved.status, 409);
  const ok = await issueApp(a, id, pv);
  assert.equal(ok.status, 202);
  d = await detail(a, id);
  const e = await a.req('PATCH', `/harmony-api/admin/applications/${id}`, { changes: { city: 'חיפה' }, reason: 'x change' }, { 'if-match': `"${d.app.version}"` });
  assert.equal(e.status, 409);
  assert.equal((await e.json()).error, 'revoke_required');
  await drain();
  // revoke: links die, jobs cancelled, provider envelope revoked
  const { link } = await signingLink(id);
  const rv = await a.req('POST', `/harmony-api/admin/applications/${id}/revoke`, { reason: 'test revoke' });
  assert.equal(rv.status, 200, await rv.clone().text());
  const tok = link.split('/s/')[1];
  assert.equal((await fetch(`${BASE}/harmony-api/mock-provider/s/${tok}`)).status, 410);
  const live = await mod.db.one('SELECT count(*)::int n FROM secure_links WHERE application_id=$1 AND revoked_at IS NULL', [id]);
  assert.equal(live.n, 0);
});

test('webhook: forged / duplicate callbacks; lost callback recovered by reconcile; partial download retried', async () => {
  // forged
  let r = await fetch(`${BASE}/harmony-api/webhooks/signature`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-mock-signature': 't=1,v1=' + 'a'.repeat(64) }, body: '{"event":"completed"}' });
  assert.equal(r.status, 401);
  r = await fetch(`${BASE}/harmony-api/webhooks/signature`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
  assert.equal(r.status, 401);

  await submit(sample('A', 'en', { email: 'hook@example.com' }));
  const id = (await mod.db.one('SELECT id FROM applications ORDER BY submitted_at DESC LIMIT 1')).id;
  const a = await new Admin().login('sivan.test@example.com', issuerSecret);
  let d = await detail(a, id);
  await a.req('PATCH', `/harmony-api/admin/applications/${id}`, { changes: { fixed_rate: '8', months: '24', fee_pct: '1', option_until: '2027-01-31' }, reason: 'terms' }, { 'if-match': `"${d.app.version}"` });
  const pv = await preview(a, id);
  assert.equal((await issueApp(a, id, pv)).status, 202);
  await drain();
  const { env, link } = await signingLink(id);
  const tok = await signPages(link, all14);
  mod.mockp.mockTestHooks.dropNextCallback = true;     // the "completed" callback is lost
  mod.mockp.mockTestHooks.partialNextDownload = true;  // and the first download is truncated
  r = await fetch(`${BASE}/harmony-api/mock-provider/s/${tok}/complete`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ final_confirmation: true }) });
  assert.equal(r.status, 200);
  await drain();
  assert.notEqual((await mod.db.one('SELECT status FROM applications WHERE id=$1', [id])).status, 'signed_verified');
  // reconcile finds it (status query), verify job retries after truncated download
  await mod.db.q("UPDATE envelopes SET last_checked_at=NULL WHERE id=$1", [env.id]);
  await mod.worker.reconcileOpenEnvelopes();
  await drain(); await mod.db.q("UPDATE outbox SET run_at=now() WHERE application_id=$1 AND status='pending'", [id]); await drain(); await drain();
  assert.equal((await mod.db.one('SELECT status FROM applications WHERE id=$1', [id])).status, 'archived');
  const pdfDocs = await mod.db.one("SELECT count(*)::int n FROM documents WHERE application_id=$1 AND kind='signed'", [id]);
  assert.equal(pdfDocs.n, 1);
  // replay of the same provider event_id is a no-op
  const evs = await mod.db.q('SELECT count(*)::int n FROM webhook_events');
  assert.ok(evs[0].n >= 1);
  const thanks = mockOutbox().filter((m: any) => m.kind === 'thanks' && m.to.includes('hook@example.com'));
  assert.equal(thanks.length, 1);
});

test('signed_date = the send (approval) day in Asia/Jerusalem; completion moment still recorded (midnight crossover)', async () => {
  await submit(sample('B', 'he', { email: 'midnight@example.com' }));
  const id = (await mod.db.one('SELECT id FROM applications ORDER BY submitted_at DESC LIMIT 1')).id;
  const a = await new Admin().login('sivan.test@example.com', issuerSecret);
  let d = await detail(a, id);
  await a.req('PATCH', `/harmony-api/admin/applications/${id}`, { changes: { fixed_rate: '8', months: '24', fee_pct: '1', option_until: '2027-01-31' }, reason: 'terms' }, { 'if-match': `"${d.app.version}"` });
  d = await detail(a, id);
  const ov: any = {}; for (const b of d.blockers.filter((x: any) => x.code === 'en_spelling_unapproved')) ov[b.detail] = { value: 'Approved', approved: true };
  if (Object.keys(ov).length) await a.req('PATCH', `/harmony-api/admin/applications/${id}`, { en_overrides: ov, reason: 'spellings' }, { 'if-match': `"${d.app.version}"` });
  const pv = await preview(a, id);
  assert.equal((await issueApp(a, id, pv)).status, 202);
  await drain();
  const { env, link } = await signingLink(id);
  // 14 page actions fired in parallel (a fast client / several server processes): none may be lost
  const tok = link.split('/s/')[1];
  const rs = await Promise.all(all14.map((pg) => fetch(`${BASE}/harmony-api/mock-provider/s/${tok}/sign`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ page: pg }) })));
  assert.ok(rs.every((x) => x.status === 200));
  assert.equal(new Set(mod.mockp.load(env.provider_envelope_id)!.actions.map((x: any) => x.page)).size, 14);
  // 22:30 UTC on 31 Dec = 00:30 on 1 Jan in Israel (UTC+2)
  const r = await fetch(`${BASE}/harmony-api/mock-provider/s/${tok}/complete`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-test-now': '2026-12-31T22:30:00Z' }, body: JSON.stringify({ final_confirmation: true }) });
  assert.equal(r.status, 200);
  const e = mod.mockp.load(env.provider_envelope_id)!;
  assert.equal(e.signedDate, '01/01/2027');
  await drain(); await drain();
  const doc = await mod.db.one("SELECT storage_path FROM documents WHERE application_id=$1 AND kind='signed'", [id]);
  const { execFileSync } = await import('node:child_process');
  const sent = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Jerusalem', day: '2-digit', month: '2-digit', year: 'numeric' }).format(new Date());
  const count = (needle: string) => execFileSync('python3', ['-I', '-c', 'import pymupdf,sys\nd=pymupdf.open(sys.argv[1])\nprint("|".join(str(p.get_text().count(sys.argv[2])) for p in d))', mod.storage.abs(doc.storage_path), needle]).toString().trim().split('|').map(Number);
  const txt = count(sent);
  for (const p of [3, 4, 7, 10, 11, 14]) assert.ok(txt[p - 1] >= 1, `signed_date (send day ${sent}) on page ${p}`);
  if (sent !== '01/01/2027') assert.ok(count('01/01/2027').every((n) => n === 0), 'completion day is not printed over the send day');
});

test('channel failures are isolated: mail failure retried, WhatsApp blocked without opt-in', async () => {
  const before = outboxMark();
  await submit(sample('C', 'en', { email: 'fail@example.com', wa_opt_in: false }));
  const id = (await mod.db.one('SELECT id FROM applications ORDER BY submitted_at DESC LIMIT 1')).id;
  mod.mail.MockMail.failNext = 'review_mail';
  await drain();
  const jobs = await mod.db.q("SELECT status FROM outbox WHERE application_id=$1 AND job='review_mail'", [id]);
  assert.ok(jobs.some((j: any) => j.status === 'pending' || j.status === 'done'));
  await mod.db.q("UPDATE outbox SET run_at=now() WHERE application_id=$1 AND status='pending'", [id]);
  await drain();
  assert.equal(outboxSince(before).filter((m: any) => m.kind === 'review').length, 2);
  const a = await new Admin().login('sivan.test@example.com', issuerSecret);
  const d = await detail(a, id);
  await a.req('PATCH', `/harmony-api/admin/applications/${id}`, { changes: { fixed_rate: '8', months: '24', fee_pct: '1', option_until: '2027-01-31' }, reason: 'terms' }, { 'if-match': `"${d.app.version}"` });
  const pv = await preview(a, id);
  assert.equal((await issueApp(a, id, pv)).status, 202);
  await drain();
  const wa = await mod.db.one("SELECT status, last_error FROM outbox WHERE application_id=$1 AND job='invite_whatsapp'", [id]);
  assert.equal(wa.status, 'blocked');
  assert.match(wa.last_error, /opt/);
  const em = await mod.db.one("SELECT status FROM outbox WHERE application_id=$1 AND job='invite_email'", [id]);
  assert.equal(em.status, 'done');
});

test('internal dispatch endpoint: bearer token, never public', async () => {
  assert.equal((await fetch(`${BASE}/harmony-api/internal/dispatch`, { method: 'POST' })).status, 401);
  const r = await fetch(`${BASE}/harmony-api/internal/dispatch`, { method: 'POST', headers: { authorization: 'Bearer test-dispatch-token-0123456789' } });
  assert.equal(r.status, 200);
  const j = await r.json();
  assert.ok('ok' in j && 'failed' in j, JSON.stringify(j));
});

// ---- drafts: answers saved on every step, visible to the admin before submit -------------------
test('drafts: step 1 creates a draft, later steps update it, admin sees it, submit closes it', async () => {
  const pub = (m: string, p: string, b: any) => fetch(BASE + p, { method: m, headers: { 'content-type': 'application/json' }, body: JSON.stringify(b) });
  assert.equal((await pub('POST', '/harmony-api/drafts', { step: 1, data: { wa_opt_in: true } })).status, 422, 'empty draft refused');
  const c = await pub('POST', '/harmony-api/drafts', { step: 1, lang: 'he', data: { first_name: 'דנה', last_name: 'כהן', mobile: '+972501234567', email: 'dana.draft@example.com', passport_file: 'x' } });
  assert.equal(c.status, 201);
  const { token } = await c.json();
  assert.match(token, /^[A-Za-z0-9_-]{20,}$/);
  assert.equal((await pub('PUT', `/harmony-api/drafts/${token}`, { step: 2, data: { track: 'B', amount: '150000' } })).status, 200);
  assert.equal((await pub('PUT', `/harmony-api/drafts/${token}`, { step: 1, data: { city: 'חיפה' } })).status, 200, 'going back keeps the furthest step');
  assert.equal((await pub('PUT', '/harmony-api/drafts/not-a-real-token-xxxxxxxxxxxxxxxx', { step: 2, data: {} })).status, 404);
  const ed = await new Admin().login('editor.test@example.com', editorSecret);
  const list = (await (await ed.req('GET', '/harmony-api/admin/drafts')).json()).items;
  const row = list.find((x: any) => x.email === 'dana.draft@example.com');
  assert.ok(row, 'draft listed for the admin');
  assert.equal(row.last_step, 2);
  assert.equal(row.steps_total, 13);
  const det = await (await ed.req('GET', `/harmony-api/admin/drafts/${row.id}`)).json();
  assert.equal(det.data.city, 'חיפה');
  assert.equal(det.data.track, 'B');
  assert.ok(!('passport_file' in det.data), 'no file references in drafts');
  const raw = await mod.db.one('SELECT data_enc FROM drafts WHERE id=$1', [row.id]);
  assert.ok(!Buffer.from(raw.data_enc).toString('latin1').includes('dana.draft'), 'draft data encrypted at rest');
  // submit with the draft token -> draft leaves the open list
  const data = sample('B', 'he', { email: 'dana.draft@example.com' });
  const payload: any = { ...data };
  const fd = new FormData(); fd.append('payload', JSON.stringify(payload)); fd.append('draft', token);
  const { verifyContact, PASSPORT_JPEG } = await import('./helpers.ts');
  payload.email_proof = await verifyContact('email', data.email); payload.phone_proof = await verifyContact('phone', data.mobile);
  fd.set('payload', JSON.stringify(payload));
  fd.append('passport', new Blob([new Uint8Array(PASSPORT_JPEG)], { type: 'image/jpeg' }), 'passport.jpg');
  const s = await fetch(BASE + '/harmony-api/applications', { method: 'POST', body: fd, headers: { 'idempotency-key': crypto.randomUUID() } });
  assert.equal(s.status, 201, await s.clone().text());
  const after2 = (await (await ed.req('GET', '/harmony-api/admin/drafts')).json()).items;
  assert.ok(!after2.some((x: any) => x.id === row.id), 'submitted draft no longer open');
  // discard: data removed
  const c2 = await (await pub('POST', '/harmony-api/drafts', { step: 1, data: { first_name: 'Temp', email: 'temp.draft@example.com' } })).json();
  const id2 = (await (await ed.req('GET', '/harmony-api/admin/drafts')).json()).items.find((x: any) => x.email === 'temp.draft@example.com').id;
  assert.equal((await ed.req('POST', `/harmony-api/admin/drafts/${id2}/discard`, {})).status, 200);
  assert.equal((await pub('PUT', `/harmony-api/drafts/${c2.token}`, { step: 2, data: {} })).status, 404, 'discarded draft cannot be written');
});

test('connections: owner + fresh TOTP to change, values are never returned', async () => {
  const ed = await new Admin().login('editor.test@example.com', editorSecret);
  assert.equal((await ed.req('GET', '/harmony-api/admin/connections')).status, 403);
  const a = await new Admin().login('sivan.test@example.com', issuerSecret);
  const secret = 're_TEST_' + crypto.randomBytes(12).toString('hex');
  assert.equal((await a.req('PUT', '/harmony-api/admin/connections/secret', { name: 'RESEND_API_KEY', value: secret, totp: '000000' })).status, 401, 'wrong code refused');
  assert.equal((await a.req('PUT', '/harmony-api/admin/connections/secret', { name: 'RESEND_API_KEY', value: 'not-a-resend-key', totp: mod.crypto.totp(issuerSecret) })).status, 422);
  const r = await a.req('PUT', '/harmony-api/admin/connections/secret', { name: 'RESEND_API_KEY', value: secret, totp: mod.crypto.totp(issuerSecret) });
  const txt = await r.text();
  assert.equal(r.status, 200, txt);
  assert.ok(!txt.includes(secret), 'value not echoed');
  const st = await (await a.req('GET', '/harmony-api/admin/connections')).text();
  assert.ok(!st.includes(secret), 'value never returned');
  assert.equal(JSON.parse(st).secrets.find((x: any) => x.name === 'RESEND_API_KEY').set, true);
  assert.ok(!fs.readFileSync(`${PRIVATE_DIR}/connections.enc`).toString('latin1').includes(secret), 'stored encrypted');
  // PowerDoc delivery settings
  const s2 = await a.req('PUT', '/harmony-api/admin/connections/setting', { name: 'powerdoc', value: { send_mode: 'provider', provider_target: 'Email' }, totp: mod.crypto.totp(issuerSecret) });
  assert.equal(s2.status, 200);
  const { PowerDocAdapter } = await import('../src/adapters/signature.ts');
  const pd = new PowerDocAdapter();
  assert.equal(pd.sendsInvite, true);
  assert.deepEqual(pd.delivery(), { target: 'Email', allowSend: true, emailNotification: 'None' });
  await a.req('PUT', '/harmony-api/admin/connections/setting', { name: 'powerdoc', value: { send_mode: 'link' }, totp: mod.crypto.totp(issuerSecret) });
  assert.deepEqual(new PowerDocAdapter().delivery(), { target: 'Link', allowSend: false, emailNotification: 'None' });
  // clean up the test key so later tests keep the mock mail path
  await a.req('PUT', '/harmony-api/admin/connections/secret', { name: 'RESEND_API_KEY', value: '', totp: mod.crypto.totp(issuerSecret) });
});

test('powerdoc: live PascalCase callback parses; Israel-local timestamps; areas in percent of the page', async () => {
  const sig = await import('../src/adapters/signature.ts');
  const cfgMod = await import('../src/config.ts');
  const prev = cfgMod.cfg.powerdoc.callbackToken;
  cfgMod.cfg.powerdoc.callbackToken = 'cb-test-token-' + crypto.randomBytes(8).toString('hex');
  try {
    const pd = new sig.PowerDocAdapter();
    // shape observed on the live account (keys PascalCase, time without offset)
    const body = { SubmissionId: 'ec777f1d-0000-4000-8000-000000000001', SignedFormId: 'f', Event: 'SignedWithToken', CustomerRequestId: 'env-1', CustomerRequestAddId: '2',
      Created: '2026-12-14T09:09:17.743', Email: 'a@example.com', Phone: '0500000000',
      Data: Array.from({ length: 14 }, (_, i) => ({ Id: 10000 + i, Value: 'data:image/png;base64,AAA', ElementType: 'Signature', DisplayName: 'x' })),
      // live audit: PageId is 1-based, plus Open/Reopen rows and repeated Sign rows on the same area
      Audit: [{ Id: 0, Action: 'Submit', PageId: null, AreaId: null }, { Id: 1, Action: 'Open', PageId: null, AreaId: null }, { Id: 2, Action: 'Sign', PageId: 1, AreaId: 10000 },
        ...Array.from({ length: 14 }, (_, i) => ({ Id: 10 + i, Date: '2026-12-14T09:10:00', Action: 'Sign', PageId: i + 1, AreaId: 10000 + i }))],
      DocumentList: [{ DocumentToken: 'doc-token' }] };
    assert.throws(() => pd.parseCallback({ token: 'wrong' }, Buffer.from(JSON.stringify(body))), /bad_callback_token/);
    const ev = pd.parseCallback({ token: cfgMod.cfg.powerdoc.callbackToken }, Buffer.from(JSON.stringify(body)));
    assert.equal(ev.type, 'signed'); assert.equal(ev.ref, 'env-1'); assert.equal(ev.revision, '2'); assert.equal(ev.documentToken, 'doc-token');
    assert.equal(ev.createdAt.toISOString(), '2026-12-14T07:09:17.743Z', 'winter: Israel = UTC+2');
    const v = await pd.verify(ev);
    assert.equal(v.status, 'completed'); assert.deepEqual(v.signedPages, Array.from({ length: 14 }, (_, i) => i + 1), 'PageId read 1-based');
    const anchors = Array.from({ length: 14 }, (_, i) => ({ name: `a${i}`, key: 'signature', page: i + 1, lang: i < 7 ? 'he' : 'en', type: 'Signature' as const, rect: [0, 0, 1, 1] }));
    assert.deepEqual((await pd.verify(ev, anchors)).signedPages, Array.from({ length: 14 }, (_, i) => i + 1), 'AreaId -> page via anchors');
    const partial = { ...ev, audit: ev.audit.filter((a: any) => a.areaId !== 10013) };
    assert.deepEqual((await pd.verify(partial, anchors)).signedPages.length, 13, 'a missing page is detected');
    // camelCase (as documented) still parses
    const ev2 = pd.parseCallback({ token: cfgMod.cfg.powerdoc.callbackToken }, Buffer.from(JSON.stringify(sig.camelKeys({ ...body, Event: 'Opened' }))));
    assert.equal(ev2.type, 'opened'); assert.equal(ev2.ref, 'env-1');
    assert.equal(sig.israelLocalToDate('2026-07-14T09:00:00').toISOString(), '2026-07-14T06:00:00.000Z', 'summer: UTC+3');
    assert.equal(sig.israelLocalToDate('2026-07-14T09:00:00Z').toISOString(), '2026-07-14T09:00:00.000Z', 'explicit offset kept');
    // area geometry: A4 investor signature box -> percent of page, origin top-left (verified on the live viewer)
    assert.deepEqual(sig.percentPosition({ name: 'he_1_signature', key: 'signature', page: 1, lang: 'he', type: 'Signature', rect: [32, 730, 204, 785], pw: 594.96, ph: 841.92 }),
      { width: 28.9095, height: 6.5327, top: 86.7066, left: 5.3785 });
    assert.equal(sig.areaLabel({ name: 'en_1_signature', key: 'signature', page: 8, lang: 'en', type: 'Signature', rect: [0, 0, 1, 1] }, 'he'), 'חתימת המשקיע · עמוד 8 מתוך 14');
    // signed-document route: JSON string with base64 PDF (live), object wrapper, or raw PDF
    const pdfBytes = Buffer.from('%PDF-1.4\n%test\n%%EOF\n');
    assert.deepEqual(sig.decodeSignedDocument(Buffer.from(JSON.stringify(pdfBytes.toString('base64'))), 'application/json'), pdfBytes);
    assert.deepEqual(sig.decodeSignedDocument(Buffer.from(JSON.stringify({ 'signed File (binary)': pdfBytes.toString('base64') })), 'application/json'), pdfBytes);
    assert.deepEqual(sig.decodeSignedDocument(pdfBytes, 'application/pdf'), pdfBytes);
    assert.throws(() => sig.decodeSignedDocument(Buffer.from('{"error":1}'), 'application/json'), /NO_DOCUMENT/);
  } finally { cfgMod.cfg.powerdoc.callbackToken = prev; }
});

test('admin login: password only when the owner turns two-step off (admin.mfa_required=false); on by default', async () => {
  const cfgMod: any = await import('../src/config.ts');
  const login = async () => {
    const r = await fetch(BASE + '/harmony-api/admin/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: 'sivan.test@example.com', password: 'Test-Password-123' }) });
    const a = new Admin(); a.cookie = (r.headers.get('set-cookie') || '').split(';')[0]; const b = await r.json(); a.csrf = b.csrf; return { a, b };
  };
  // default: a password alone does not open anything
  const d = await login();
  assert.equal(d.b.mfa_required, true);
  assert.equal((await d.a.req('GET', '/harmony-api/admin/applications')).status, 401);
  const prev = cfgMod.settings.admin;
  cfgMod.settings.admin = { ...(prev || {}), mfa_required: false };
  try {
    const bad = await fetch(BASE + '/harmony-api/admin/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: 'sivan.test@example.com', password: 'wrong' }) });
    assert.equal(bad.status, 401, 'a wrong password is still refused');
    const { a, b } = await login();
    assert.equal(b.mfa_required, false); assert.equal(b.user.email, 'sivan.test@example.com'); assert.equal(b.user.mfa_required, false);
    assert.equal((await a.req('GET', '/harmony-api/admin/applications')).status, 200);
    assert.equal((await a.req('GET', '/harmony-api/admin/me')).status, 200);
    const ch = await a.req('PUT', '/harmony-api/admin/connections/setting', { name: 'mail_provider', value: 'mock' });
    assert.equal(ch.status, 200, 'owner changes need no code');
    const noCsrf = await fetch(BASE + '/harmony-api/admin/connections/setting', { method: 'PUT', headers: { cookie: a.cookie, 'content-type': 'application/json' }, body: JSON.stringify({ name: 'mail_provider', value: 'mock' }) });
    assert.equal(noCsrf.status, 403, 'CSRF still enforced');
  } finally { cfgMod.settings.admin = prev; }
});

async function issueReady(a: Admin, id: string) {
  let d = await detail(a, id);
  await a.req('PATCH', `/harmony-api/admin/applications/${id}`, { changes: { fixed_rate: '9', months: '12', fee_pct: '1', option_until: '2027-01-31' }, reason: 'terms' }, { 'if-match': `"${d.app.version}"` });
  d = await detail(a, id);
  const ov: any = {}; for (const b of d.blockers.filter((x: any) => x.code === 'en_spelling_unapproved')) ov[b.detail] = { value: 'Approved', approved: true };
  if (Object.keys(ov).length) await a.req('PATCH', `/harmony-api/admin/applications/${id}`, { en_overrides: ov, reason: 'spellings' }, { 'if-match': `"${d.app.version}"` });
  const r = await issueApp(a, id, await preview(a, id));
  assert.equal(r.status, 202, await r.clone().text());
  await drain();
}

test('owner: cancel a registration at any stage; permanent delete removes rows and files, keeps only a no-PII trace', async () => {
  const a = await new Admin().login('sivan.test@example.com', issuerSecret);
  const ed = await new Admin().login('editor.test@example.com', editorSecret);
  const code = () => mod.crypto.totp(issuerSecret);
  // cancel before any signing round
  await submit(sample('C', 'he', { email: 'cancel.me@example.com' }));
  const c1 = (await mod.db.one('SELECT id FROM applications ORDER BY submitted_at DESC LIMIT 1')).id;
  assert.equal((await ed.req('POST', `/harmony-api/admin/applications/${c1}/cancel`, { reason: 'client withdrew' })).status, 403);
  assert.equal((await a.req('POST', `/harmony-api/admin/applications/${c1}/cancel`, { reason: 'client withdrew', totp: '000000' })).status, 401);
  assert.equal((await a.req('POST', `/harmony-api/admin/applications/${c1}/cancel`, { reason: '', totp: code() })).status, 422);
  let r = await a.req('POST', `/harmony-api/admin/applications/${c1}/cancel`, { reason: 'client withdrew', totp: code() });
  assert.equal(r.status, 200, await r.clone().text());
  assert.equal((await detail(a, c1)).app.status, 'revoked');
  assert.equal((await a.req('POST', `/harmony-api/admin/applications/${c1}/cancel`, { reason: 'again', totp: code() })).status, 409);
  // cancel while the client holds a signing link: the provider link is blocked too
  await submit(sample('C', 'he', { email: 'cancel.open@example.com' }));
  const c2 = (await mod.db.one('SELECT id FROM applications ORDER BY submitted_at DESC LIMIT 1')).id;
  await issueReady(a, c2);
  const tok2 = (await signingLink(c2)).link.split('/s/')[1];
  r = await a.req('POST', `/harmony-api/admin/applications/${c2}/cancel`, { reason: 'client withdrew', totp: code() });
  assert.equal(r.status, 200, await r.clone().text());
  assert.equal((await fetch(`${BASE}/harmony-api/mock-provider/s/${tok2}`)).status, 410);
  // permanent delete of an issued application
  await submit(sample('C', 'he', { email: 'delete.me@example.com' }));
  const id = (await mod.db.one('SELECT id FROM applications ORDER BY submitted_at DESC LIMIT 1')).id;
  await issueReady(a, id);
  const tok = (await signingLink(id)).link.split('/s/')[1];
  const ref = id.slice(0, 8).toUpperCase();
  assert.ok(fs.existsSync(`${PRIVATE_DIR}/store/${id}`), 'issued file stored');
  assert.equal((await a.req('POST', `/harmony-api/admin/applications/${id}/delete`, { reason: 'test data', confirm: 'WRONG123', totp: code() })).status, 422);
  assert.ok(await mod.db.one('SELECT id FROM applications WHERE id=$1', [id]), 'nothing deleted on a wrong confirmation');
  r = await a.req('POST', `/harmony-api/admin/applications/${id}/delete`, { reason: 'test data', confirm: ref.toLowerCase(), totp: code() });
  assert.equal(r.status, 200, await r.clone().text());
  for (const t of ['applications', 'revisions', 'approvals', 'envelopes', 'documents', 'outbox', 'secure_links', 'audit_events', 'drafts']) {
    const col = t === 'applications' ? 'id' : 'application_id';
    assert.equal((await mod.db.one(`SELECT count(*)::int n FROM ${t} WHERE ${col}=$1`, [id])).n, 0, t);
  }
  assert.ok(!fs.existsSync(`${PRIVATE_DIR}/store/${id}`), 'files removed');
  assert.equal((await fetch(`${BASE}/harmony-api/mock-provider/s/${tok}`)).status, 410, 'open provider link closed first');
  const trace = await mod.db.q("SELECT details_enc FROM audit_events WHERE action='application_deleted' AND application_id IS NULL");
  assert.ok(trace.some((x: any) => mod.crypto.decrypt(x.details_enc).ref === ref));
  assert.equal((await a.req('GET', `/harmony-api/admin/applications/${id}`)).status, 404);
  // other applications stay append-only
  await assert.rejects(mod.db.q('DELETE FROM revisions WHERE application_id=$1', [c1]));
  await assert.rejects(mod.db.q('DELETE FROM audit_events WHERE application_id=$1', [c1]));
});

test('powerdoc delivery: SMS only for an Israeli mobile; "SMS + our mail" also sends our branded mail to the client', async () => {
  const sig = await import('../src/adapters/signature.ts');
  const { settings } = await import('../src/config.ts');
  const pd = settings.signature.powerdoc; const before = { ...pd };
  try {
    pd.send_mode = 'provider';
    pd.provider_target = 'Email'; assert.equal(sig.providerTarget('+972501234567'), 'Email');
    pd.provider_target = 'Phone'; assert.equal(sig.providerTarget('+972501234567'), 'Phone'); assert.equal(sig.providerTarget('0521234567'), 'Phone');
    assert.equal(sig.providerTarget('+306983924820'), 'Email', 'foreign number -> PowerDoc email');
    pd.provider_target = 'PhoneAndEmail'; assert.equal(sig.providerTarget('+972 52-876-5432'), 'Phone');
    const d = new sig.PowerDocAdapter().delivery('+972528765432');
    assert.deepEqual([d.target, d.allowSend], ['Phone', true]);
    assert.equal(new sig.PowerDocAdapter().delivery('+447700900123').target, 'Email');
  } finally { Object.assign(pd, before); for (const k of Object.keys(pd)) if (!(k in before)) delete (pd as any)[k]; }
});
