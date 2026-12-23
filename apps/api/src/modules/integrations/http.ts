import { ApiError, type Env, outboundProblem } from '../../kernel.ts';

/** Another service refused or could not be reached. The message is written for the person who set up the connection. */
export class ServiceError extends ApiError {
  /** The service's own status, or 0 when it never answered. */
  upstream: number;
  /** Seconds to wait before trying again, when the service said so. */
  retryAfter?: number;
  /** Set when every call would fail the same way: a bad token, a limit, a server that is down. */
  whole: boolean;
  constructor(message: string, upstream = 0, whole = false, retryAfter?: number) {
    super(422, 'service_error', message);
    this.upstream = upstream;
    this.whole = whole;
    this.retryAfter = retryAfter;
  }
}

export interface Answer<T = any> {
  status: number;
  headers: Headers;
  data: T;
}
export interface Call {
  service: string;
  url: string;
  method?: string;
  headers?: Record<string, string>;
  body?: unknown;
}

/** The first useful sentence in an error body. GitHub, GitLab and Jira each have their own shape. */
function detail(d: any): string {
  if (!d || typeof d !== 'object') return '';
  const flat = (v: any): string[] =>
    typeof v === 'string'
      ? [v]
      : Array.isArray(v)
        ? v.flatMap(flat)
        : v && typeof v === 'object'
          ? Object.entries(v).flatMap(([k, x]) => flat(x).map((s) => `${k} ${s}`))
          : [];
  const said = [
    ...flat(d.errorMessages),
    ...flat(d.errors && !Array.isArray(d.errors) ? d.errors : []),
    ...(Array.isArray(d.errors)
      ? d.errors.map((e: any) => e?.message ?? [e?.field, e?.code].filter(Boolean).join(' '))
      : []),
    ...flat(d.message),
    ...flat(d.error_description ?? d.error),
  ].filter(Boolean);
  return said.join('. ').replace(/\s+/g, ' ').slice(0, 300);
}
export function retryAfter(h: Headers): number | undefined {
  const v = h.get('retry-after');
  if (!v) return undefined;
  const s = /^\d+$/.test(v) ? Number(v) : (Date.parse(v) - Date.now()) / 1000;
  return Number.isFinite(s) ? Math.min(Math.max(Math.ceil(s), 1), 86_400) : undefined;
}

/**
 * Calls a JSON API. Redirects are handled here and only within one origin. Following them blindly would drop the token
 * or turn a POST into a GET, and a self-hosted server that moved from http to https would then fail in a baffling way.
 */
export async function callJson<T = any>(env: Env, c: Call): Promise<Answer<T>> {
  let url = c.url;
  const method = c.method ?? 'GET';
  for (let hop = 0; ; hop++) {
    let r: Response, text: string;
    try {
      r = await env.fetch(url, {
        method,
        redirect: 'manual',
        signal: AbortSignal.timeout(15_000),
        headers: {
          accept: 'application/json',
          'user-agent': 'QORE',
          ...(c.body !== undefined && { 'content-type': 'application/json' }),
          ...c.headers,
        },
        body: c.body === undefined ? undefined : JSON.stringify(c.body),
      });
      text = await r.text();
    } catch (e) {
      throw new ServiceError(`${c.service} did not answer. ${outboundProblem(e)}`, 0, true);
    }
    if (r.status >= 300 && r.status < 400) {
      const to = r.headers.get('location'),
        next = to && URL.canParse(to, url) ? new URL(to, url) : null,
        same = next?.origin === new URL(url).origin;
      if (next && same && hop < 3 && (method === 'GET' || r.status === 307 || r.status === 308)) {
        url = next.href;
        continue;
      }
      throw new ServiceError(
        next && !same
          ? `${c.service} sends visitors on to ${next.origin}. Use that address in the connection.`
          : `${c.service} answered with a redirect QORE can't follow. Check the address.`,
        r.status,
        !same,
      );
    }
    let data: any;
    try {
      data = text ? JSON.parse(text) : undefined;
    } catch {
      if (r.ok)
        throw new ServiceError(`${c.service} answered with a web page, not data. Check the address.`, r.status, true);
    }
    if (r.ok) return { status: r.status, headers: r.headers, data };
    const said = detail(data),
      more = said && ` It said: ${said}`,
      wait = retryAfter(r.headers);
    // GitHub reports its limits as 403.
    if (r.status === 429 || (r.status === 403 && (wait || r.headers.get('x-ratelimit-remaining') === '0')))
      throw new ServiceError(`${c.service} asked QORE to slow down. Try again later.`, r.status, true, wait);
    if (r.status === 401)
      throw new ServiceError(
        `${c.service} refused the token. Make a new one and save it in the connection.`,
        401,
        true,
      );
    if (r.status === 403) throw new ServiceError(`The ${c.service} token is not allowed to do this.${more}`, 403);
    if (r.status === 404 || r.status === 410)
      throw new ServiceError(`${c.service} can't find that, or the token can't see it.`, r.status);
    if (r.status >= 500) throw new ServiceError(`${c.service} has a problem right now (${r.status}).`, r.status, true);
    throw new ServiceError(`${c.service} did not accept that.${more || ` It answered ${r.status}.`}`, r.status);
  }
}
