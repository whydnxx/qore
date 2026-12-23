import { inWorkspace } from '../../db/database.ts';
import { LIVE_CHANNEL, live, registry, type Ctx, type Env } from '../../kernel.ts';

/**
 * Runs `fn` in a workspace without a request behind it, for background work. `record` does what it does for a person,
 * so a change that came from GitHub shows in the activity feed and sends alerts like any other.
 */
export function asSystem<T>(env: Env, workspaceId: string, name: string, fn: (c: Ctx) => Promise<T>): Promise<T> {
  return inWorkspace(env.db, workspaceId, (sql) => {
    const c: Ctx = {
      sql,
      env,
      workspaceId,
      actor: { userId: null, name, role: 'admin', via: name },
      params: undefined,
      query: undefined,
      body: undefined,
      request: new Request(env.publicUrl),
      async record(ev) {
        await sql(
          `insert into activity (workspace_id, project_id, actor, event, summary, subject_type, subject_ref, data) values ($1,$2,$3,$4,$5,$6,$7,$8)`,
          [
            workspaceId,
            ev.projectId ?? null,
            name,
            ev.event,
            ev.summary,
            ev.type,
            ev.ref ?? null,
            JSON.stringify(ev.data ?? {}),
          ],
        );
        await notify(c, ev.event, ev.projectKey, ev.ref);
        for (const m of registry) await m.onEvent?.(c, ev);
      },
      again: (next) => asSystem(env, workspaceId, name, next),
    };
    return fn(c);
  });
}
/** Refreshes open screens without adding to the activity feed. */
export const notify = (c: Ctx, type: string, projectKey?: string, ref?: string | null) =>
  c.sql(`select pg_notify($1, $2)`, [
    LIVE_CHANNEL,
    live(c.workspaceId, { type, projectKey, ref: ref ?? undefined, actorId: null }),
  ]);
