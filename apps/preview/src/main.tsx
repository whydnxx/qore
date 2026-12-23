import { PGlite } from '@electric-sql/pglite';
import initdbUrl from '@electric-sql/pglite/initdb.wasm?url';
import wasmUrl from '@electric-sql/pglite/pglite.wasm?url';
import dataUrl from 'virtual:database-files';
import { createRoot } from 'react-dom/client';
import { useState } from 'react';
import { Router } from 'wouter';
import { memoryLocation } from 'wouter/memory-location';
import { createApp } from '@qore/api/app';
import { migrate } from '@qore/api/db/migrate';
import { pgliteParsers, wrapPglite } from '@qore/api/db/pglite';
import type { Env } from '@qore/api/kernel';
import { memoryStore } from '@qore/api/modules/files/services';
import { modules } from '@qore/api/modules/index';
import { App } from '@qore/web/app';
import { queryClient, setTransport } from '@qore/web/api';
import '@qore/web/app.css';
import { PEOPLE, seedSample } from '@qore/api/sample/seed';

// The preview is the real app: the same server code and database engine, running inside the page instead of on a server.
const step = (text: string, value: number) => {
  document.getElementById('step')!.textContent = text;
  (document.getElementById('bar') as HTMLProgressElement).value = value;
};
const MB = 1024 * 1024;
let got = 0;
async function load(url: string) {
  const r = await fetch(url);
  if (!r.ok || !r.body) throw new Error(`A part of the preview did not load (${r.status}).`);
  const parts: BlobPart[] = [],
    reader = r.body.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return new Blob(parts);
    parts.push(value as BlobPart);
    got += value.length;
    step(`Loading the database, ${(got / MB).toFixed(1)} of 18 MB`, Math.min(80, (got / (17.4 * MB)) * 80));
  }
}
const files = async (url: string) => {
  const text = await (await load(url)).text(),
    bytes = new Uint8Array((text.length / 4) * 3);
  // atob on all of it at once would briefly need several copies in memory. A phone may not have room.
  let at = 0;
  for (let i = 0; i < text.length; i += 400_000)
    for (const ch of atob(text.slice(i, i + 400_000))) bytes[at++] = ch.charCodeAt(0);
  return new Blob([bytes.subarray(0, at)]);
};
const wasm = async (url: string) => WebAssembly.compile(await (await load(url)).arrayBuffer());

async function start() {
  const [fsBundle, wasmModule, initdbWasmModule] = await Promise.all([files(dataUrl), wasm(wasmUrl), wasm(initdbUrl)]);
  step('Starting the database', 84);
  const db = wrapPglite(await PGlite.create({ parsers: pgliteParsers, fsBundle, wasmModule, initdbWasmModule } as any));
  await migrate(db);
  const env: Env = {
    db,
    secret: crypto.randomUUID() + crypto.randomUUID(),
    publicUrl: 'https://qore.example',
    fetch: async () => {
      throw Object.assign(new Error(), {
        name: 'BlockedAddress',
        message: 'This preview runs inside the page, so it cannot reach other services. It works on a server.',
      });
    },
    files: memoryStore(),
    secureCookies: false,
    allowSignup: true,
  };
  const app = await createApp(env);
  step('Adding a sample team', 92);
  const { slug, tokens } = await seedSample(app, db);
  let token = tokens['Maya Chen'];
  setTransport(async (path, init = {}) =>
    app.request(`/api/v1${path}`, {
      ...init,
      headers: { ...(init.headers as object), authorization: `Bearer ${token}` },
    }),
  );
  setInterval(async () => {
    for (const m of modules) await m.tick?.(env).catch(() => {});
  }, 5000);

  const { hook, searchHook } = memoryLocation({ path: `/w/${slug}/SHOP/overview` });
  function Preview() {
    const [who, setWho] = useState<string>('Maya Chen');
    return (
      <div className="preview">
        <p>
          Preview with sample data. Reloading starts over.{' '}
          <label>
            See it as{' '}
            <select
              value={who}
              onChange={(e) => {
                token = tokens[e.target.value];
                queryClient.clear();
                setWho(e.target.value);
              }}
            >
              {PEOPLE.map(([name, role]) => (
                <option key={name} value={name}>
                  {name}, {role}
                </option>
              ))}
            </select>
          </label>
        </p>
        <Router hook={hook} searchHook={searchHook}>
          <App key={who} />
        </Router>
      </div>
    );
  }
  createRoot(document.getElementById('root')!).render(<Preview />);
}
start().catch((e) => step(`The preview could not start here. ${(e as Error).message}`, 0));
