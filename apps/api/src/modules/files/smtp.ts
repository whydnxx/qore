import { createTransport } from 'nodemailer';
import type { SendMail } from './services.ts';

/** Reads SMTP_URL and MAIL_FROM. Without them QORE sends no email, and everything else works. */
export function mailerFrom(env: Record<string, string | undefined>): SendMail | undefined {
  if (!env.SMTP_URL) return undefined;
  if (!env.MAIL_FROM) throw new Error('Set MAIL_FROM too: the address that email from QORE comes from.');
  const url = new URL(env.SMTP_URL);
  if (!['smtp:', 'smtps:'].includes(url.protocol)) throw new Error('SMTP_URL must start with smtp:// or smtps://.');
  const from = env.MAIL_FROM,
    secure = url.protocol === 'smtps:';
  const smtp = createTransport({
    host: url.hostname,
    port: Number(url.port) || (secure ? 465 : 587),
    secure,
    // A password must not cross the network in the clear, so with one the server has to offer encryption.
    requireTLS: !secure && !!url.username,
    auth: url.username ? { user: decodeURIComponent(url.username), pass: decodeURIComponent(url.password) } : undefined,
    connectionTimeout: 15_000,
    socketTimeout: 30_000,
  });
  return async (m) => {
    await smtp.sendMail({ from, ...m, headers: { 'Auto-Submitted': 'auto-generated' } });
  };
}
