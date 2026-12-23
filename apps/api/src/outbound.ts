import { lookup } from 'node:dns';
import { request as httpRequest, type IncomingMessage } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { BlockList, isIP, type LookupFunction } from 'node:net';
import type { Fetch } from './kernel.ts';

/**
 * QORE calls addresses that people type in: a self-hosted GitLab, a webhook, an AI endpoint. On a shared server that must
 * not become a way to reach the machine itself, its neighbours or a cloud metadata service. The check runs on the
 * resolved IP at the moment of connecting, so a redirect or a changed DNS answer can't get around it.
 */
// Two lists, because BlockList also tests an IPv4 address against IPv6 ranges, as ::ffff:a.b.c.d.
const reserved = { ipv4: new BlockList(), ipv6: new BlockList() };
for (const [net, bits] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.88.99.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 3],
] as const)
  reserved.ipv4.addSubnet(net, bits, 'ipv4');
// Outside 2000::/3 nothing is public. Inside it, these ranges are documentation or carry an IPv4 address within them.
for (const [net, bits] of [
  ['::', 3],
  ['4000::', 2],
  ['8000::', 1],
  ['2001::', 23],
  ['2001:db8::', 32],
  ['2002::', 16],
] as const)
  reserved.ipv6.addSubnet(net, bits, 'ipv6');

export interface OutboundRules {
  allows(host: string, ip: string): boolean;
}
/** `allow` lists host names, IPs and CIDR ranges that may be private, separated by commas. "*" turns the guard off. */
export function outboundRules(allow = ''): OutboundRules {
  const hosts = new Set<string>(),
    nets = new BlockList();
  for (const item of allow
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean)) {
    const [ip, bits] = item.split('/'),
      v = isIP(ip);
    if (!v) hosts.add(item);
    else if (bits) nets.addSubnet(ip, Number(bits), v === 6 ? 'ipv6' : 'ipv4');
    else nets.addAddress(ip, v === 6 ? 'ipv6' : 'ipv4');
  }
  return {
    allows(host, ip) {
      if (hosts.has('*') || hosts.has(host.toLowerCase())) return true;
      // An IPv4 address can arrive written as IPv6.
      const plain = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(ip)?.[1] ?? ip,
        v = isIP(plain) === 6 ? 'ipv6' : 'ipv4';
      return nets.check(plain, v) || !reserved[v].check(plain, v);
    },
  };
}
class BlockedAddress extends Error {
  constructor(host: string) {
    super(`${host} is on a private network. The person who runs this server can allow it with OUTBOUND_ALLOW.`);
    this.name = 'BlockedAddress';
  }
}

const CONNECT_MS = 10_000,
  QUIET_MS = 120_000,
  MAX_BYTES = 20 * 1024 * 1024,
  MAX_HOPS = 20;
const failed = (code: string) => Object.assign(new Error(code), { code });

/**
 * A fetch for `Env.fetch` that refuses private addresses unless they are allowed. The body must be a string.
 *
 * It is built on node:http because Bun's own fetch, and the undici that Bun ships, give no say in which address a name
 * resolves to: they accept undici's `dispatcher` and ignore it, which would turn this guard off without an error.
 */
export function guardedFetch(allow?: string): Fetch {
  const rules = outboundRules(allow);
  const checkedLookup: LookupFunction = (host, options, done) =>
    lookup(host, { ...options, all: true }, (err, found) => {
      const ok = (found ?? []).filter((a) => rules.allows(host, a.address));
      if (err || !ok.length) return done(err ?? new BlockedAddress(host), '');
      if (options.all) done(null, ok);
      else done(null, ok[0].address, ok[0].family);
    });

  /** One request, without following redirects. */
  const send = (url: URL, method: string, headers: Headers, body: string | undefined, signal?: AbortSignal | null) =>
    new Promise<Response>((resolve, reject) => {
      const host = url.hostname.replace(/^\[|\]$/g, '');
      // A literal IP never goes through lookup, so it is checked here.
      if (isIP(host) && !rules.allows(host, host)) throw new BlockedAddress(host);
      signal?.throwIfAborted();
      const secure = url.protocol === 'https:';
      const req = (secure ? httpsRequest : httpRequest)(url, {
        method,
        headers: Object.fromEntries(headers),
        lookup: checkedLookup,
        // A connection of its own, so none is reused that a different set of rules opened.
        agent: false,
      });
      let timer: ReturnType<typeof setTimeout>;
      const expect = (ms: number, code: string) => {
        clearTimeout(timer);
        timer = setTimeout(() => req.destroy(failed(code)), ms);
      };
      const stop = () => req.destroy(signal!.reason);
      const finish = () => {
        clearTimeout(timer);
        signal?.removeEventListener('abort', stop);
      };
      signal?.addEventListener('abort', stop, { once: true });
      expect(CONNECT_MS, 'CONNECT_TIMEOUT');
      req.on('socket', (s) => s.once(secure ? 'secureConnect' : 'connect', () => expect(QUIET_MS, 'HEADERS_TIMEOUT')));
      req.on('error', (e) => {
        finish();
        reject(signal?.aborted ? signal.reason : e);
      });
      req.on('response', (res) => {
        try {
          resolve(toResponse(res, () => expect(QUIET_MS, 'BODY_TIMEOUT'), finish, signal));
        } catch (e) {
          // Response refuses a status outside 200 to 599, and a throw in this listener would end the process.
          finish();
          reject(e);
          req.destroy();
        }
      });
      req.end(body);
    });

  return async (input, init = {}) => {
    let url = new URL(input),
      method = init.method?.toUpperCase() ?? 'GET',
      body = init.body as string | undefined;
    const headers = new Headers(init.headers);
    // Nothing here unpacks a compressed answer.
    headers.set('accept-encoding', 'identity');
    try {
      for (let hop = 0; ; hop++) {
        if (!/^https?:$/.test(url.protocol)) throw failed('BAD_PROTOCOL');
        if (body !== undefined) headers.set('content-length', String(new TextEncoder().encode(body).length));
        const r = await send(url, method, headers, body, init.signal);
        const to = [301, 302, 303, 307, 308].includes(r.status) && r.headers.get('location');
        if (!to || init.redirect === 'manual') return r;
        await r.body?.cancel();
        if (hop === MAX_HOPS) throw failed('TOO_MANY_REDIRECTS');
        const next = new URL(to, url);
        // The same rules as fetch: credentials stay with their origin, and a redirected POST becomes a GET.
        if (next.origin !== url.origin) for (const h of ['authorization', 'cookie', 'host']) headers.delete(h);
        if ((r.status === 303 && method !== 'HEAD') || (r.status < 303 && method === 'POST')) {
          method = 'GET';
          body = undefined;
          for (const h of ['content-type', 'content-length']) headers.delete(h);
        }
        url = next;
      }
    } catch (e) {
      if (init.signal?.aborted) throw init.signal.reason;
      throw new TypeError('fetch failed', { cause: e });
    }
  };
}

function toResponse(res: IncomingMessage, waiting: () => void, finish: () => void, signal?: AbortSignal | null) {
  const headers = new Headers();
  for (let i = 0; i < res.rawHeaders.length; i += 2) headers.append(res.rawHeaders[i], res.rawHeaders[i + 1]);
  const status = res.statusCode!;
  if ([204, 205, 304].includes(status)) {
    res.resume();
    finish();
    return new Response(null, { status, headers });
  }
  let size = 0,
    over = false;
  const body = new ReadableStream<Uint8Array>({
    start(out) {
      const end = (e?: unknown) => {
        if (over) return;
        over = true;
        finish();
        if (!e) return out.close();
        out.error(signal?.aborted ? signal.reason : e);
        res.destroy();
      };
      waiting();
      res.on('data', (chunk: Uint8Array) => {
        if (over) return;
        size += chunk.length;
        if (size > MAX_BYTES) return end(failed('ANSWER_TOO_LARGE'));
        out.enqueue(new Uint8Array(chunk));
        waiting();
        if ((out.desiredSize ?? 0) <= 0) res.pause();
      });
      res.on('end', () => end());
      res.on('error', end);
      res.on('close', () => end(failed('CLOSED_EARLY')));
    },
    pull() {
      res.resume();
    },
    cancel() {
      over = true;
      finish();
      res.destroy();
    },
  });
  return new Response(body, { status, headers });
}
