import { readFile, stat } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';

const root = new URL('../../web/dist', import.meta.url).pathname;
const types: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.woff2': 'font/woff2',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
};
const security = {
  'x-content-type-options': 'nosniff',
  'x-frame-options': 'DENY',
  'referrer-policy': 'same-origin',
  'content-security-policy':
    "default-src 'self'; img-src 'self' data: blob:; media-src 'self' blob:; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
};

/** Serves the built web app. Any path that is not a file gets index.html, so links into the app work. */
export async function page(pathname: string): Promise<Response> {
  const wanted = join(root, normalize(decodeURIComponent(pathname)));
  const file =
    wanted.startsWith(root) && extname(wanted) && (await stat(wanted).catch(() => null))?.isFile() ? wanted : null;
  if (!file && pathname.startsWith('/assets/')) return new Response('Not found', { status: 404 });
  const path = file ?? join(root, 'index.html');
  const body = await readFile(path).catch(() => null);
  if (!body) return new Response('The web app is not built yet. Run "bun run build".', { status: 503 });
  return new Response(new Uint8Array(body), {
    headers: {
      ...security,
      'content-type': types[extname(path)] ?? 'application/octet-stream',
      'cache-control': pathname.startsWith('/assets/') ? 'public, max-age=31536000, immutable' : 'no-cache',
    },
  });
}
