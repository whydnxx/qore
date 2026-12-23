import { chromium, type BrowserContextOptions, type Page } from 'playwright-core';
import { seedSample } from '@qore/api/sample/seed';
import type { Env } from '@qore/api/kernel';
import { page as web } from '@qore/api/web';
import { testApp } from '@qore/api/test/helpers';

export const DESKTOP: BrowserContextOptions = { viewport: { width: 1440, height: 900 } };
export const PHONE: BrowserContextOptions = { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true };

/** A server with the built web app and a Chrome to open it in. `as` signs a person of the sample team in. */
export async function world(options: { sample?: boolean; env?: Partial<Env> } = {}) {
  let handle: (r: Request) => Response | Promise<Response> = () => new Response('Starting', { status: 503 });
  const server = Bun.serve({ port: 0, idleTimeout: 255, fetch: (r) => handle(r) });
  const url = `http://localhost:${server.port}`,
    problems: string[] = [];
  const { app, db, env } = await testApp({ publicUrl: url, ...options.env });
  handle = (r) => {
    const path = new URL(r.url).pathname;
    return path.startsWith('/api/') ? app.fetch(r) : web(path);
  };
  const sample = options.sample ? await seedSample(app, db) : undefined;
  const browser = await chromium.launch(
    process.env.CHROME_PATH
      ? { executablePath: process.env.CHROME_PATH, args: ['--no-sandbox'] }
      : { channel: 'chrome' },
  );
  async function open(context: BrowserContextOptions = DESKTOP): Promise<Page> {
    const p = await (await browser.newContext(context)).newPage();
    p.setDefaultTimeout(6000);
    p.on('pageerror', (e) => problems.push(`${p.url()}: ${e.message}`));
    return p;
  }
  return {
    url,
    app,
    db,
    env,
    problems,
    open,
    async as(name: string, path: string, context?: BrowserContextOptions) {
      const p = await open(context);
      await p.context().addCookies([{ name: 'qore_session', value: sample!.tokens[name], url }]);
      await p.goto(`${url}/w/${sample!.slug}/${path}`);
      return p;
    },
    async close() {
      await browser.close();
      server.stop(true);
    },
  };
}
export const button = (p: Page, name: string | RegExp) =>
  p.getByRole('button', { name, exact: typeof name === 'string' });
export const see = (p: Page, text: string | RegExp) => p.getByText(text).first().waitFor();
export const wider = (p: Page) => p.evaluate(() => document.documentElement.scrollWidth - innerWidth);
