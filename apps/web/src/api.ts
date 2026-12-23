import { QueryClient, useQuery, type UseQueryOptions } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import type { LiveEvent, Me } from '@qore/shared/types';

export class RequestError extends Error {
  status: number;
  code: string;
  fields: Record<string, string>;
  constructor(status: number, code: string, message: string, fields: Record<string, string> = {}) {
    super(message);
    this.status = status;
    this.code = code;
    this.fields = fields;
  }
}
type Transport = (path: string, init: RequestInit) => Promise<Response>;
let transport: Transport = (path, init) => fetch(`/api/v1${path}`, init);
/** The preview swaps the network for a server running in the page. */
export const setTransport = (t: Transport) => {
  transport = t;
};
let workspace = '';
export const setWorkspace = (slug: string) => {
  workspace = slug;
};

export const rawRequest = (path: string, init: RequestInit = {}) =>
  transport(path, { ...init, headers: { ...(workspace && { 'x-qore-workspace': workspace }), ...init.headers } });

export async function send<T = any>(method: string, path: string, body?: unknown): Promise<T> {
  const raw = body instanceof FormData;
  let r: Response;
  try {
    r = await rawRequest(path, {
      method,
      headers: body && !raw ? { 'content-type': 'application/json' } : {},
      body: raw ? body : body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw new RequestError(0, 'offline', 'QORE could not be reached. Check your connection and try again.');
  }
  const data = r.status === 204 ? undefined : await r.json().catch(() => undefined);
  if (r.ok) return data;
  if (r.status === 401 && path !== '/auth/login') queryClient.setQueryData(['/me'], null);
  throw new RequestError(
    r.status,
    data?.error?.code ?? 'error',
    data?.error?.message ?? 'Something went wrong. Try again.',
    data?.error?.fields,
  );
}
export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 10_000,
      retry: (n, e) => n < 2 && !(e instanceof RequestError && e.status >= 400 && e.status < 500),
    },
    mutations: { retry: false },
  },
});
/** Reads an endpoint. The path is the cache key; pass null to wait. */
export function useGet<T>(path: string | null, options: Partial<UseQueryOptions<T>> = {}) {
  return useQuery<T>({ queryKey: [path], queryFn: () => send<T>('GET', path!), enabled: path !== null, ...options });
}
export const refresh = (...prefixes: string[]) =>
  queryClient.invalidateQueries({
    predicate: (q) =>
      prefixes.length === 0 ? q.queryKey[0] !== '/me' : prefixes.some((p) => String(q.queryKey[0]).startsWith(p)),
  });
export const useMe = () =>
  useQuery<Me | null>({
    queryKey: ['/me'],
    staleTime: Infinity,
    queryFn: () =>
      send<Me>('GET', '/me').catch((e) => {
        if (e.status === 401) return null;
        throw e;
      }),
  });

/** Listens for changes and refetches what is on screen. Returns whether the connection is up. */
export function useLive(slug: string) {
  const [connected, setConnected] = useState(false);
  useEffect(() => {
    let stop = false,
      wait = 1000,
      timer: ReturnType<typeof setTimeout> | undefined;
    const ac = new AbortController(),
      touched = new Set<string>();
    const flush = () => {
      timer = undefined;
      const keys = [...touched];
      touched.clear();
      refresh(
        ...(keys.includes('*')
          ? []
          : [...keys.map((k) => `/projects/${k}`), '/activity', '/notifications', '/projects']),
      );
    };
    (async () => {
      let first = true;
      while (!stop) {
        try {
          const r = await rawRequest('/events', { signal: ac.signal });
          if (!r.ok || !r.body) throw new Error();
          setConnected(true);
          wait = 1000;
          if (!first) refresh(); // anything may have changed while we were away
          first = false;
          const reader = r.body.pipeThrough(new TextDecoderStream()).getReader();
          let buf = '';
          for (;;) {
            const { value, done } = await reader.read();
            if (done) break;
            buf += value;
            const parts = buf.split('\n\n');
            buf = parts.pop()!;
            for (const p of parts) {
              const line = p.split('\n').find((l) => l.startsWith('data:'));
              if (!line) continue;
              const e = JSON.parse(line.slice(5)) as LiveEvent;
              if (e.type === 'hello') continue;
              touched.add(e.projectKey ?? '*');
              timer ??= setTimeout(flush, 250);
            }
          }
        } catch {
          /* reconnect below */
        }
        if (stop) return;
        setConnected(false);
        await new Promise((r) => setTimeout(r, wait));
        wait = Math.min(wait * 2, 30_000);
      }
    })();
    return () => {
      stop = true;
      ac.abort();
      clearTimeout(timer);
    };
  }, [slug]);
  return connected;
}
