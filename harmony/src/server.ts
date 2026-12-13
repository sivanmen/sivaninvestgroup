// HARMONY Digital Onboarding V2 — standalone server (no WordPress dependency).
//   /harmony-application/  client form + signing gateway pages (static)
//   /harmony-admin/        admin UI (static; data only via authenticated API)
//   /harmony-api/          API
import Fastify from 'fastify';
import cookie from '@fastify/cookie';
import multipart from '@fastify/multipart';
import fstatic from '@fastify/static';
import path from 'node:path';
import { ROOT, cfg, settings } from './config.ts';
import publicRoutes from './routes/public.ts';
import adminRoutes from './routes/admin.ts';
import webhookRoutes from './routes/webhooks.ts';
import internalRoutes from './routes/internal.ts';
import mockRoutes from './routes/mock.ts';
import { dispatchOnce } from './jobs/worker.ts';
import { dispatchEnabled } from './routes/internal.ts';

export async function build() {
  const app = Fastify({ logger: { level: process.env.LOG_LEVEL || 'info', redact: ['req.headers.authorization', 'req.headers.cookie', 'req.headers.token', 'req.headers["x-csrf"]'] },
    trustProxy: true, bodyLimit: 2_000_000 });

  // keep the raw body for every JSON request (webhook signatures need the exact bytes)
  app.addContentTypeParser('application/json', { parseAs: 'buffer' }, (req: any, body: Buffer, done) => {
    req.rawBody = body;
    if (!body.length) return done(null, {});
    try { done(null, JSON.parse(body.toString('utf8'))); } catch { const e: any = new Error('bad_json'); e.statusCode = 400; done(e); }
  });
  await app.register(cookie);
  await app.register(multipart);

  app.addHook('onSend', async (req, reply, payload) => {
    reply.header('x-content-type-options', 'nosniff');
    reply.header('referrer-policy', 'no-referrer');
    reply.header('x-frame-options', 'DENY');
    reply.header('permissions-policy', 'camera=(), microphone=(), geolocation=(), interest-cohort=()');
    if (cfg.production) reply.header('strict-transport-security', 'max-age=31536000');
    if (!reply.getHeader('content-security-policy'))
      reply.header('content-security-policy', "default-src 'self'; img-src 'self' data: blob:; style-src 'self'; script-src 'self'; connect-src 'self'; frame-src 'self' blob:; object-src 'self' blob:; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
    return payload;
  });

  await app.register(fstatic, { root: path.join(ROOT, 'public', 'harmony-application'), prefix: '/harmony-application/', decorateReply: false });
  await app.register(fstatic, { root: path.join(ROOT, 'public', 'harmony-admin'), prefix: '/harmony-admin/', decorateReply: false });
  await app.register(fstatic, { root: path.join(ROOT, 'public', 'shared'), prefix: '/harmony-shared/', decorateReply: false });
  app.get('/', async (_req, reply) => reply.redirect('/harmony-application/'));

  await app.register(publicRoutes);
  await app.register(adminRoutes);
  await app.register(webhookRoutes);
  await app.register(internalRoutes);
  await app.register(mockRoutes);
  return app;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const app = await build();
  await app.listen({ port: cfg.port, host: cfg.host });
  // Local scheduler ONLY when configured (never together with n8n): same logic as /internal/dispatch.
  if (settings.scheduler === 'local') {
    setInterval(async () => {
      try { if (await dispatchEnabled()) { const r = await dispatchOnce(); if (r.claimed) app.log.info({ dispatch: r }, 'local dispatch'); } }
      catch (e) { app.log.error(e); }
    }, 15000);
    app.log.info('local scheduler active (scheduler=local)');
  }
}
