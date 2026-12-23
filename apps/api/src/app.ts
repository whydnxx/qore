import { Hono } from 'hono';
import { streamSSE } from 'hono/streaming';
import { authRoutes, parse, readJson, resolveActor } from './auth.ts';
import { inWorkspace, type Sql } from './db/database.ts';
import { ApiError, LIVE_CHANNEL, live, type Ctx, type Env } from './kernel.ts';
import { modules } from './modules/index.ts';
import { openapi } from './openapi.ts';
import { can } from '@qore/shared/permissions';

/** The reporters send up to 500 results at a time, each with up to 20,000 characters of error text. */
const MAX_JSON = 20 * 1024 * 1024;

export async function createApp(env: Env) {
  const app = new Hono().basePath('/api/v1');
  const subscribers = new Set<{ workspaceId: string; send(data: string): void }>();
  await env.db.listen(LIVE_CHANNEL, (payload) => {
    const { w, ...event } = JSON.parse(payload);
    const data = JSON.stringify(event);
    for (const s of subscribers) if (s.workspaceId === w) s.send(data);
  });

  app.onError((e, c) => {
    if (e instanceof ApiError)
      return c.json({ error: { code: e.code, message: e.message, fields: e.fields } }, e.status as any);
    const code = (e as any).code;
    // Reaching these means a feature skipped a check; the database still refused, so answer usefully rather than with a 500.
    if (code === '23505') return c.json({ error: { code: 'conflict', message: 'That already exists.' } }, 409);
    if (code === '23503')
      return c.json({ error: { code: 'invalid', message: 'That refers to something that does not exist.' } }, 422);
    if (code === '22P02') return c.json({ error: { code: 'not_found', message: 'That was not found.' } }, 404);
    if (code === '57014')
      return c.json({ error: { code: 'too_slow', message: 'That took too long. Try it with less at once.' } }, 503);
    console.error(e);
    return c.json({ error: { code: 'server_error', message: 'Something went wrong on our side. Try again.' } }, 500);
  });
  app.notFound((c) => c.json({ error: { code: 'not_found', message: 'There is no such endpoint.' } }, 404));

  app.get('/health', async (c) => {
    await env.db.tx((sql) => sql(`select 1`));
    return c.json({ ok: true });
  });
  // Open to everyone: people who only see the sign-in page or a shared report are entitled to the source too.
  app.get('/about', (c) => c.json({ sourceUrl: env.sourceUrl ?? null }));
  app.get('/openapi.json', (c) => c.json(openapi(env.publicUrl)));
  app.route('/', authRoutes(env));
  for (const m of modules) m.open?.(app, env);

  app.get('/events', async (c) => {
    const { workspaceId } = await resolveActor(c, env);
    return streamSSE(c, async (stream) => {
      const queue: string[] = ['{"type":"hello"}'];
      let wake = () => {},
        open = true;
      const sub = {
        workspaceId,
        send(d: string) {
          queue.push(d);
          wake();
        },
      };
      subscribers.add(sub);
      stream.onAbort(() => {
        open = false;
        subscribers.delete(sub);
        wake();
      });
      const started = Date.now();
      try {
        // Ends after ten minutes so a removed member or signed-out browser has to prove itself again. Clients reconnect.
        while (open && Date.now() - started < 600_000) {
          while (queue.length && open) await stream.writeSSE({ data: queue.shift()! });
          if (!open) break;
          const more = await new Promise<boolean>((r) => {
            const t = setTimeout(() => r(false), 25_000);
            wake = () => {
              clearTimeout(t);
              r(true);
            };
          });
          if (!more && open) await stream.write(': still here\n\n');
        }
      } finally {
        subscribers.delete(sub);
      }
    });
  });

  for (const m of modules)
    for (const e of m.endpoints) {
      app.on(e.method.toUpperCase(), e.path.replace(/\{(\w+)\}/g, ':$1'), async (c) => {
        const { workspaceId, actor } = await resolveActor(c, env);
        if (!can(actor.role, e.perm))
          throw new ApiError(403, 'not_allowed', 'Your role does not allow that. Ask a workspace admin.');
        const params = e.params ? await parse(e.params, c.req.param()) : undefined;
        const query = e.query ? await parse(e.query, c.req.query()) : undefined;
        const body = e.body ? await parse(e.body, await readJson(c, MAX_JSON)) : undefined;
        const context = (sql: Sql): Ctx => {
          const ctx: Ctx = {
            sql,
            env,
            workspaceId,
            actor,
            params,
            query,
            body,
            request: c.req.raw,
            async record(ev) {
              await sql(
                `insert into activity (workspace_id, project_id, actor_id, actor, event, summary, subject_type, subject_ref, data) values ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
                [
                  workspaceId,
                  ev.projectId ?? null,
                  actor.userId,
                  actor.name,
                  ev.event,
                  ev.summary,
                  ev.type,
                  ev.ref ?? null,
                  JSON.stringify(ev.data ?? {}),
                ],
              );
              await sql(`select pg_notify($1, $2)`, [
                LIVE_CHANNEL,
                live(workspaceId, {
                  type: ev.event,
                  projectKey: ev.projectKey,
                  ref: ev.ref ?? undefined,
                  actorId: actor.userId,
                }),
              ]);
              for (const mod of modules) await mod.onEvent?.(ctx, ev);
            },
            again: (fn) => inWorkspace(env.db, workspaceId, (next) => fn(context(next))),
          };
          return ctx;
        };
        let out = await inWorkspace(env.db, workspaceId, (sql) => e.handle(context(sql)));
        if (typeof out === 'function') out = await out();
        if (out instanceof Response) return out;
        return out === undefined ? c.body(null, 204) : c.json(out as any, e.method === 'post' ? 201 : 200);
      });
    }
  return app;
}
export type App = Awaited<ReturnType<typeof createApp>>;
