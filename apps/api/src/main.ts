import { createApp } from './app.ts';
import { startBackground } from './background.ts';
import { connect } from './db/pg.ts';
import { migrate } from './db/migrate.ts';
import { modules } from './modules/index.ts';
import type { Env } from './kernel.ts';
import type { FileStore, SendMail } from './modules/files/services.ts';
import { mailerFrom } from './modules/files/smtp.ts';
import { storageFrom } from './modules/files/storage.ts';
import { guardedFetch } from './outbound.ts';
import { clientOf } from './throttle.ts';
import { page } from './web.ts';

const need = (k: string) =>
  process.env[k] ||
  (() => {
    console.error(`Set ${k}. See .env.example.`);
    process.exit(1);
  })();
const port = Number(process.env.PORT ?? 8080),
  publicUrl = (process.env.PUBLIC_URL ?? `http://localhost:${port}`).replace(/\/$/, '');
const secret = need('QORE_SECRET');
if (secret.length < 32) {
  console.error('QORE_SECRET must be at least 32 characters.');
  process.exit(1);
}
const sourceUrl = process.env.SOURCE_URL || undefined;
if (sourceUrl && !/^https?:\/\//.test(sourceUrl)) {
  console.error('SOURCE_URL must start with https:// or http://.');
  process.exit(1);
}
const proxies = process.env.TRUST_PROXY ? Number(process.env.TRUST_PROXY) : undefined;
if (proxies !== undefined && !(Number.isInteger(proxies) && proxies >= 0)) {
  console.error('TRUST_PROXY must be the number of proxies in front of QORE, such as 1.');
  process.exit(1);
}
let files: FileStore, mail: SendMail | undefined;
try {
  files = storageFrom(process.env);
  mail = mailerFrom(process.env);
} catch (e) {
  console.error((e as Error).message);
  process.exit(1);
}
const db = connect(need('DATABASE_URL'));
const applied = await migrate(db);
if (applied.length) console.log(`Applied migrations: ${applied.join(', ')}`);

const env: Env = {
  db,
  secret,
  publicUrl,
  fetch: guardedFetch(process.env.OUTBOUND_ALLOW),
  secureCookies: publicUrl.startsWith('https:'),
  allowSignup: process.env.ALLOW_SIGNUP !== 'false',
  sourceUrl,
  files,
  mail,
  client: (req) => clientOf(req, server.requestIP(req)?.address ?? '', proxies),
};
const api = await createApp(env);
const server = Bun.serve({
  port,
  // Bun hangs up after 10 quiet seconds by default. Live updates are quiet for 25, and an AI service can take longer. 255 is the most it allows.
  idleTimeout: 255,
  // Each upload has its own limit, set where it is read. Bun's 128 MB would override a larger FILES_MAX_MB.
  maxRequestBodySize: Number.MAX_SAFE_INTEGER,
  // Otherwise Bun answers an error with a page that shows source code and paths, unless NODE_ENV says production.
  development: false,
  error(e) {
    if (e instanceof URIError) return new Response('Bad address', { status: 400 });
    console.error(e);
    return new Response('Something went wrong.', { status: 500 });
  },
  fetch(req) {
    const { pathname } = new URL(req.url);
    return pathname.startsWith('/api/') ? api.fetch(req) : page(pathname);
  },
});
console.log(`QORE is running at ${publicUrl}`);

const stopBackground = startBackground(env, modules);

for (const s of ['SIGINT', 'SIGTERM'] as const)
  process.on(s, () => {
    stopBackground();
    server.stop();
    setTimeout(() => process.exit(0), 5000).unref();
    db.close().finally(() => process.exit(0));
  });
