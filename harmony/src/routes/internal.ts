// POST /harmony-api/internal/dispatch — called every minute by n8n (Header Auth) with an EMPTY body.
// Narrow authorisation + rate limit; returns only success/failure counts. n8n never approves,
// signs or chooses a client.
import type { FastifyInstance } from 'fastify';
import { cfg, settings } from '../config.ts';
import { safeEqual } from '../lib/crypto.ts';
import { getSetting } from '../lib/db.ts';
import { dispatchOnce } from '../jobs/worker.ts';
import { rateLimit, sendError } from './common.ts';
import { HttpError } from '../lib/apps.ts';

export async function dispatchEnabled() {
  const override = await getSetting('dispatch_enabled', null);
  return override === null ? settings.dispatch_enabled === true : override === true;
}

export default async function internalRoutes(app: FastifyInstance) {
  app.post('/harmony-api/internal/dispatch', async (req, reply) => {
    try {
      rateLimit(req, 'dispatch', 6, 60000);
      const h = String(req.headers.authorization || '');
      if (!cfg.dispatchToken || !safeEqual(h, `Bearer ${cfg.dispatchToken}`)) throw new HttpError(401, 'unauthorized');
      if (settings.scheduler !== 'n8n') throw new HttpError(409, 'scheduler_is_local');  // never two schedulers
      if (!(await dispatchEnabled())) return { ok: 0, failed: 0, disabled: true };
      const r = await dispatchOnce();
      return { ok: r.ok, failed: r.failed, ...(r as any).skipped ? { skipped: true } : {} };
    } catch (e) { return sendError(reply, e); }
  });

  app.get('/harmony-api/health', async () => ({ ok: true }));
}
