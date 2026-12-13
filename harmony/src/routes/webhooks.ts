// POST /harmony-api/webhooks/signature — raw body, provider signature, time limit, unique event_id,
// stored BEFORE returning success. Processing (re-verification with the provider API) happens in
// the verify_and_archive job; the callback alone is never proof.
import type { FastifyInstance } from 'fastify';
import { pool, one, q, audit } from '../lib/db.ts';
import { encrypt } from '../lib/crypto.ts';
import { signatureAdapter } from '../adapters/index.ts';
import { enqueue } from '../jobs/queue.ts';

export default async function webhookRoutes(app: FastifyInstance) {
  app.post('/harmony-api/webhooks/signature', { config: { rawBody: true } }, async (req: any, reply) => {
    const raw: Buffer = req.rawBody;
    if (!raw || raw.length > 2_000_000) return reply.code(413).send({ ok: false });
    const adapter = signatureAdapter();
    let ev;
    try { ev = adapter.parseCallback(req.headers, raw); }
    catch (e: any) {
      // forged / stale / malformed: record (encrypted) and reject
      await q(`INSERT INTO webhook_events(provider, event_id, signature_ok, raw_enc, status, note) VALUES ($1,$2,false,$3,'rejected',$4) ON CONFLICT (event_id) DO NOTHING`,
        [adapter.name, 'rejected:' + Date.now() + ':' + Math.random().toString(36).slice(2), encrypt({ headers: { 'content-type': req.headers['content-type'] }, body: raw.toString('utf8').slice(0, 20000) }), String(e.message).slice(0, 100)]);
      return reply.code(401).send({ ok: false });
    }
    if (Date.now() - ev.createdAt.getTime() > 72 * 3600 * 1000) return reply.code(400).send({ ok: false, error: 'stale_event' });
    const env = await one('SELECT * FROM envelopes WHERE id::text=$1 OR provider_envelope_id=$2', [String(ev.ref || ''), ev.providerEnvelopeId]);
    const ins = await one(`INSERT INTO webhook_events(provider, event_id, envelope_id, event_type, signature_ok, raw_enc) VALUES ($1,$2,$3,$4,true,$5)
                           ON CONFLICT (event_id) DO NOTHING RETURNING id`, [adapter.name, ev.eventId, env?.id || null, ev.type, encrypt({ body: raw.toString('utf8') })]);
    if (!ins) return reply.send({ ok: true, duplicate: true });          // duplicate callback: idempotent
    if (!env) { await q("UPDATE webhook_events SET status='ignored', note='unknown_envelope' WHERE id=$1", [ins.id]); return reply.send({ ok: true }); }
    // reject events from an old version
    const approval = await one('SELECT * FROM approvals WHERE id=$1', [env.approval_id]);
    const appRow = await one('SELECT * FROM applications WHERE id=$1', [env.application_id]);
    if (String(ev.revision) && String(ev.revision) !== String(env.revision)) { await q("UPDATE webhook_events SET status='rejected', note='revision_mismatch' WHERE id=$1", [ins.id]); return reply.send({ ok: true }); }
    if (env.status === 'revoked' || approval.status !== 'active' && approval.status !== 'completed' || appRow.current_revision !== env.revision) {
      if (ev.type === 'signed') { await q("UPDATE applications SET manual_review='signed_event_for_inactive_version', updated_at=now() WHERE id=$1", [env.application_id]); }
      await q("UPDATE webhook_events SET status='rejected', note='old_version' WHERE id=$1", [ins.id]);
      await audit(pool, env.application_id, 'system', 'webhook_old_version_rejected', { type: ev.type });
      return reply.send({ ok: true });
    }
    if (ev.type === 'signed') {
      await q("UPDATE envelopes SET status='completed', completed_at=COALESCE(completed_at, now()) WHERE id=$1 AND status IN ('sent','partial','completed')", [env.id]);
      await enqueue(pool, { app: env.application_id, rev: env.revision, job: 'verify_and_archive', channel: 'provider', recipient: 'client', payload: { envelope_id: env.id, event: ev } });
    } else if (ev.type === 'other' && ev.signedAreas.length) {
      await q("UPDATE envelopes SET status='partial' WHERE id=$1 AND status='sent'", [env.id]);
      await q("UPDATE applications SET status='partial', updated_at=now() WHERE id=$1 AND status='awaiting_signature'", [env.application_id]);
      for (const a of ev.signedAreas) if (a.page > 0) await q("INSERT INTO page_actions(envelope_id, page, action, at, source) VALUES ($1,$2,'signed',now(),'callback') ON CONFLICT DO NOTHING", [env.id, a.page]);
    } else if (['declined', 'expired', 'blocked'].includes(ev.type)) {
      const st = ev.type === 'blocked' ? 'revoked' : ev.type;
      await q('UPDATE envelopes SET status=$2 WHERE id=$1', [env.id, st]);
      if (ev.type !== 'blocked') await q('UPDATE applications SET status=$2, updated_at=now() WHERE id=$1', [env.application_id, st]);
      await q("UPDATE outbox SET status='cancelled' WHERE application_id=$1 AND status IN ('pending','blocked') AND job IN ('invite_email','invite_whatsapp')", [env.application_id]);
    }
    await q("UPDATE webhook_events SET status='processed' WHERE id=$1", [ins.id]);
    return reply.send({ ok: true });
  });
}
