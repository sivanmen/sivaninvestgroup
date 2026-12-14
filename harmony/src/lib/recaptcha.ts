// Google reCAPTCHA v3 (the same site key as sivaninvestgroup.com). The secret is server-only (RECAPTCHA_SECRET).
// Without a secret: tests/local dev skip the check; production refuses (fail closed).
import { cfg, settings } from '../config.ts';
import { HttpError } from './apps.ts';
import { safeEqual } from './crypto.ts';

export type CaptchaResult = { ok: boolean; skipped?: boolean; score?: number };

export async function verifyCaptcha(token: unknown, action: string, ip?: string): Promise<CaptchaResult> {
  const rc = settings.recaptcha || {};
  if (rc.enabled === false) return { ok: true, skipped: true };
  if (!cfg.recaptchaSecret) {
    if (cfg.production) throw new HttpError(503, 'captcha_unavailable');
    return { ok: true, skipped: true };
  }
  const t = String(token || '');
  if (!t || t.length > 4000) throw new HttpError(403, 'captcha_failed');
  // STAGING ONLY: automated end-to-end tests run where Google is unreachable. A long random secret from the private
  // .env (RECAPTCHA_TEST_BYPASS) is accepted instead of a Google token. Ignored completely in production.
  const bypass = process.env.RECAPTCHA_TEST_BYPASS || '';
  if (!cfg.production && bypass.length >= 32 && t.startsWith('test-bypass:') && safeEqual(t.slice(12), bypass)) return { ok: true, skipped: true };
  let j: any;
  try {
    const body = new URLSearchParams({ secret: cfg.recaptchaSecret, response: t, ...(ip ? { remoteip: ip } : {}) });
    const r = await fetch('https://www.google.com/recaptcha/api/siteverify', { method: 'POST', body, signal: AbortSignal.timeout(10000) });
    j = await r.json();
  } catch {
    throw new HttpError(503, 'captcha_unavailable');
  }
  const min = typeof rc.min_score === 'number' ? rc.min_score : 0.5;
  if (!j.success || (j.action && j.action !== action) || typeof j.score !== 'number' || j.score < min) throw new HttpError(403, 'captcha_failed');
  return { ok: true, score: j.score };
}
