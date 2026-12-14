import type { FastifyReply, FastifyRequest } from 'fastify';
import { HttpError } from '../lib/apps.ts';

const buckets = new Map<string, { n: number; reset: number }>();
/** Small in-memory fixed-window rate limiter (per process). */
export function rateLimit(req: FastifyRequest, bucket: string, max: number, windowMs: number) {
  if (process.env.NODE_ENV === 'test' && process.env.HARMONY_RATE_LIMIT === 'off') return; // automated tests only
  const key = bucket + ':' + req.ip;
  const now = Date.now();
  const b = buckets.get(key);
  if (!b || b.reset < now) { buckets.set(key, { n: 1, reset: now + windowMs }); return; }
  if (++b.n > max) throw new HttpError(429, 'rate_limited');
}

export function sendError(reply: FastifyReply, e: any) {
  if (e instanceof HttpError) return reply.code(e.status).send({ error: e.code, ...e.extra });
  reply.log.error(e);
  return reply.code(500).send({ error: 'internal' });
}

export const maskPhone = (p: string) => (p ? p.slice(0, 4) + '•••••' + p.slice(-3) : '');
export const maskEmail = (e: string) => { const [u, d] = String(e).split('@'); return (u || '').slice(0, 2) + '•••@' + (d || ''); };
