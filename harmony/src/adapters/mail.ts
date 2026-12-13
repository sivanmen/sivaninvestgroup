// Mail adapters. "mock" writes .eml-like JSON + HTML to private/outbox-mock (nothing leaves the server).
// "resend" uses the documented Resend REST API (domain sivaninvestgroup.com is verified there).
// "sendmail" hands the message to the hosting server's own mail system (JetServer / exim): nothing external.
//   Outside production, live sending is limited to settings.mail.live_allowlist; any other recipient makes the
//   whole message fall back to the mock outbox, so test runs can never reach a real client.
import fs from 'node:fs';
import nodemailer from 'nodemailer';
import path from 'node:path';
import { PRIVATE_DIR, cfg, settings } from '../config.ts';
import { randomToken } from '../lib/crypto.ts';

export type Attachment = { filename: string; content: Buffer; contentType: string; cid?: string };
export type Mail = { to: string[]; cc?: string[]; subject: string; html: string; text: string; attachments?: Attachment[]; tag: string; idempotencyKey: string };
export type SendResult = { providerId: string; mode: 'mock' | 'live' };

export interface MailAdapter { name: string; live: boolean; send(m: Mail): Promise<SendResult> }

const MOCK_DIR = path.join(PRIVATE_DIR, 'outbox-mock');

export class MockMail implements MailAdapter {
  name = 'mock-mail'; live = false;
  static failNext: string | null = null; // test hook: simulate a channel failure
  async send(m: Mail): Promise<SendResult> {
    if (MockMail.failNext && m.tag.startsWith(MockMail.failNext)) { MockMail.failNext = null; throw new Error('MOCK_MAIL_FAILURE'); }
    fs.mkdirSync(MOCK_DIR, { recursive: true, mode: 0o700 });
    const id = `mock-mail-${Date.now()}-${randomToken(6)}`;
    const base = path.join(MOCK_DIR, id);
    fs.writeFileSync(base + '.html', m.html, { mode: 0o600 });
    fs.writeFileSync(base + '.txt', m.text, { mode: 0o600 });
    fs.writeFileSync(base + '.json', JSON.stringify({ id, tag: m.tag, from: settings.mail.from, to: m.to, cc: m.cc || [], subject: m.subject,
      idempotencyKey: m.idempotencyKey, attachments: (m.attachments || []).map((a) => ({ filename: a.filename, cid: a.cid, bytes: a.content.length, contentType: a.contentType })) }, null, 1), { mode: 0o600 });
    for (const a of m.attachments || []) if (!a.cid) fs.writeFileSync(`${base}.att-${a.filename}`, a.content, { mode: 0o600 });
    return { providerId: id, mode: 'mock' };
  }
}

export class ResendMail implements MailAdapter {
  name = 'resend'; live = true;
  async send(m: Mail): Promise<SendResult> {
    if (!cfg.resendKey) throw new Error('BLOCKED: RESEND_API_KEY not configured');
    const body = {
      from: settings.mail.from, to: m.to, cc: m.cc, reply_to: settings.mail.reply_to, subject: m.subject, html: m.html, text: m.text,
      attachments: (m.attachments || []).map((a) => ({ filename: a.filename, content: a.content.toString('base64'), content_type: a.contentType, ...(a.cid ? { content_id: a.cid } : {}) })),
      tags: [{ name: 'flow', value: m.tag.replace(/[^a-zA-Z0-9_-]/g, '_') }],
    };
    const r = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { Authorization: `Bearer ${cfg.resendKey}`, 'Content-Type': 'application/json', 'Idempotency-Key': m.idempotencyKey.slice(0, 256) },
      body: JSON.stringify(body),
    });
    const j: any = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(`RESEND_${r.status}: ${j?.message || j?.name || 'error'}`);
    return { providerId: j.id, mode: 'live' };
  }
}

export class SendmailMail implements MailAdapter {
  name = 'sendmail'; live = true;
  static transport: any = null;
  allowed(m: Mail) {
    if (cfg.production) return true;
    const allow = new Set((settings.mail.live_allowlist || []).map((x: string) => x.toLowerCase()));
    return [...m.to, ...(m.cc || [])].every((r) => allow.has(String(r).toLowerCase()));
  }
  async send(m: Mail): Promise<SendResult> {
    if (!this.allowed(m)) return new MockMail().send(m);   // staging guard: not on the allowlist -> stays on the server
    SendmailMail.transport ||= nodemailer.createTransport({ sendmail: true, newline: 'unix', path: settings.mail.sendmail_path || '/usr/sbin/sendmail' });
    const info = await SendmailMail.transport.sendMail({
      from: settings.mail.from, to: m.to, cc: m.cc, replyTo: settings.mail.reply_to, subject: m.subject, html: m.html, text: m.text,
      attachments: (m.attachments || []).map((a) => ({ filename: a.filename, content: a.content, contentType: a.contentType, ...(a.cid ? { cid: a.cid } : {}) })),
      headers: { 'X-HARMONY-Flow': m.tag.replace(/[^a-zA-Z0-9_-]/g, '_') },
    });
    return { providerId: 'smtp:' + String(info.messageId || '').replace(/[<>]/g, '').slice(0, 120), mode: 'live' };
  }
}

/** Outside production every live provider sends only to mail.live_allowlist; anything else stays on the server (mock). */
class AllowlistGuard implements MailAdapter {
  name: string; live = true; inner: MailAdapter;
  constructor(inner: MailAdapter) { this.inner = inner; this.name = inner.name; }
  async send(m: Mail): Promise<SendResult> {
    if (!cfg.production) {
      const allow = new Set((settings.mail.live_allowlist || []).map((x: string) => x.toLowerCase()));
      if (![...m.to, ...(m.cc || [])].every((r) => allow.has(String(r).toLowerCase()))) return new MockMail().send(m);
    }
    return this.inner.send(m);
  }
}

export function mailAdapter(): MailAdapter {
  if (settings.mail.provider === 'resend') return new AllowlistGuard(new ResendMail());
  if (settings.mail.provider === 'sendmail') return new AllowlistGuard(new SendmailMail());
  return new MockMail();
}
