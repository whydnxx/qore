import type { Env, OpenConnection } from '../../kernel.ts';
import type { AlertPayload } from '@qore/shared/integrations';
import { outboundProblem } from '../../kernel.ts';
import { ServiceError, retryAfter } from './http.ts';

/** Sending the same thing again would fail again, so the delivery stops here. */
export class FinalError extends ServiceError {}
export interface Message {
  id: string;
  event: string;
  payload: AlertPayload | Record<string, unknown>;
}

async function post(env: Env, service: string, url: string, body: string, headers: Record<string, string> = {}) {
  let r: Response;
  try {
    r = await env.fetch(url, {
      method: 'POST',
      // A receiver that moved should be changed in settings. Following it could send the content somewhere unexpected.
      redirect: 'manual',
      signal: AbortSignal.timeout(10_000),
      headers: { 'content-type': 'application/json', 'user-agent': 'QORE', ...headers },
      body,
    });
    const text = await r.text();
    return { status: r.status, ok: r.ok, headers: r.headers, text };
  } catch (e) {
    throw new ServiceError(`${service} did not answer. ${outboundProblem(e)}`);
  }
}

// ---- Slack
/** Slack reads these three as markup, and "<!channel>" would wake everyone. */
const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
export function slackMessage(p: AlertPayload) {
  const d = p.data as any,
    lines: string[] = [];
  if (d.counts)
    lines.push(
      (['passed', 'failed', 'blocked', 'skipped', 'untested'] as const)
        .filter((k) => d.counts[k])
        .map((k) => `${d.counts[k]} ${k}`)
        .join(', '),
    );
  if (Array.isArray(d.results)) {
    const failed = d.results.filter((r: any) => r.status === 'failed'),
      total = Math.max(d.failed ?? 0, failed.length);
    if (d.results.length > 1) {
      for (const r of failed.slice(0, 5)) lines.push(`• ${p.project}-${r.case} ${r.title} failed`);
      if (total > Math.min(failed.length, 5)) lines.push(`and ${total - Math.min(failed.length, 5)} more failed`);
    }
  }
  if (p.event.startsWith('defect.') && d.severity) lines.push(`Severity: ${d.severity}`);
  if (p.event === 'comment.created' && d.body) lines.push(String(d.body).slice(0, 500));
  const head = `*${esc(p.actor.name)}* ${esc(p.summary)}`,
    text = [head, ...lines.filter(Boolean).map(esc)].join('\n').slice(0, 2900);
  return {
    text: `${esc(p.actor.name)} ${esc(p.summary)}`.slice(0, 2900),
    blocks: [
      { type: 'section', text: { type: 'mrkdwn', text } },
      {
        type: 'context',
        elements: [
          {
            type: 'mrkdwn',
            text: `${[p.workspace, p.project]
              .filter((x) => x !== null)
              .map((x) => esc(x!))
              .join(', ')} · <${p.url}|Open in QORE>`,
          },
        ],
      },
    ],
  };
}
export async function sendSlack(env: Env, conn: OpenConnection, body: object) {
  const url = conn.secrets.webhook ?? '';
  if (!URL.canParse(url) || new URL(url).protocol !== 'https:')
    throw new FinalError('The Slack webhook address must start with https://. Copy it from Slack again.');
  const r = await post(env, 'Slack', url, JSON.stringify(body));
  if (r.ok) return r.status;
  if (r.status === 429) throw new ServiceError('Slack asked QORE to slow down.', 429, true, retryAfter(r.headers));
  if (r.status >= 500) throw new ServiceError(`Slack has a problem right now (${r.status}).`, r.status);
  // Slack answers with a short code in plain text.
  const code = /^[a-z_]{3,60}$/.exec(r.text.trim())?.[0];
  throw new FinalError(
    code === 'channel_is_archived'
      ? 'That Slack channel is archived. Make a webhook for another channel.'
      : r.status === 404 || r.status === 410 || r.status === 403
        ? `Slack no longer accepts this webhook${code ? ` (${code})` : ''}. Make a new one in Slack and save it here.`
        : `Slack did not accept the message${code ? ` (${code})` : ''}.`,
    r.status,
  );
}

// ---- Webhook
/** Signs the time together with the body, so a receiver can refuse an old message that someone sends again. */
export async function sign(secret: string, timestamp: string, body: string) {
  const enc = new TextEncoder(),
    key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const mac = new Uint8Array(await crypto.subtle.sign('HMAC', key, enc.encode(`${timestamp}.${body}`)));
  return `sha256=${[...mac].map((b) => b.toString(16).padStart(2, '0')).join('')}`;
}
export async function sendWebhook(env: Env, conn: OpenConnection, m: Message) {
  const body = JSON.stringify(m.payload),
    timestamp = String(Math.floor(Date.now() / 1000));
  const r = await post(env, conn.name, conn.config.url, body, {
    'x-qore-event': m.event,
    'x-qore-delivery': m.id,
    'x-qore-timestamp': timestamp,
    'x-qore-signature': await sign(conn.secrets.secret, timestamp, body),
  });
  if (r.ok) return r.status;
  if (r.status === 410) throw new FinalError(`${conn.name} said it no longer wants these messages (410).`, 410);
  if (r.status >= 300 && r.status < 400)
    throw new FinalError(`${conn.name} answered with a redirect. Use the address it points to.`, r.status);
  throw new ServiceError(`${conn.name} answered ${r.status}.`, r.status, false, retryAfter(r.headers));
}
export const send = (env: Env, conn: OpenConnection, m: Message) =>
  conn.kind === 'slack' ? sendSlack(env, conn, slackMessage(m.payload as AlertPayload)) : sendWebhook(env, conn, m);
