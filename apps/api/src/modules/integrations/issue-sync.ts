import { notFound, type Ctx, type Env } from '../../kernel.ts';
import { noteConnection, openConnection } from '../connections.ts';
import { workflow } from '../workspace.ts';
import { ServiceError } from './http.ts';
import { asSystem, notify } from './system.ts';
import { tracker } from './trackers/index.ts';
import { type Issue } from './trackers/base.ts';

export interface Due {
  workspace_id: string;
  defect_id: string;
  connection_id: string;
  ref: string;
  state: 'open' | 'done';
}

/** Saves what the service says about an issue. When it was closed or reopened, moves the defect as the destination asks. */
export async function bringBack(env: Env, l: Due, service: string, issue: Issue) {
  await asSystem(env, l.workspace_id, service, async (c) => {
    const [d] = await c.sql(
      `select d.id, d.number, d.title, d.severity, d.status, d.project_id, p.key, l.state, l.ref, l.title as was_title, l.status as was_status, l.error, l.connection_id
       from issue_links l join defects d on d.id = l.defect_id join projects p on p.id = d.project_id where l.defect_id = $1 for update of l, d`,
      [l.defect_id],
    );
    // Unlinked, or linked to something else, while we were asking.
    if (!d || d.ref !== l.ref || d.connection_id !== l.connection_id) return;
    await saveLink(c, d.id, l.connection_id, issue);
    if (d.state === issue.state) {
      if (d.was_title !== issue.title || d.was_status !== issue.status || d.error || d.ref !== issue.ref)
        await notify(c, 'defect.synced', d.key, String(d.number));
      return;
    }
    const closed = issue.state === 'done',
      word = closed ? 'closed' : 'reopened';
    const [rule] = await c.sql(
      `select on_done, on_reopen from issue_destinations where project_id = $1 and connection_id = $2 order by (target = $3) desc, created_at limit 1`,
      [d.project_id, l.connection_id, issue.ref.replace(/[#-]\d+$/, '')],
    );
    const { statuses } = await workflow(c, 'defect'),
      to = statuses.find((s) => s.key === (closed ? rule?.on_done : rule?.on_reopen)),
      finished = statuses.find((s) => s.key === d.status)?.category === 'done';
    // An admin chose this move, so it may skip steps of the workflow. It never undoes a decision someone made in QORE:
    // a rejected defect stays rejected, and one that is already being worked on stays where it is.
    const move = to && to.key !== d.status && (closed ? !finished : finished || d.status === rule.on_done);
    if (move) await c.sql(`update defects set status = $2, updated_at = now() where id = $1`, [d.id, to.key]);
    await c.record({
      event: move ? 'defect.moved' : 'defect.issue_changed',
      summary: move
        ? `moved BUG-${d.number} to ${to.label} because ${issue.ref} was ${word}`
        : `${word} ${issue.ref}, linked to BUG-${d.number}`,
      type: 'defect',
      ref: String(d.number),
      projectId: d.project_id,
      projectKey: d.key,
      data: {
        number: d.number,
        title: d.title,
        severity: d.severity,
        status: move ? to.key : d.status,
        issue: { ref: issue.ref, url: issue.url, status: issue.status },
      },
    });
  });
}

export const noteLink = (env: Env, l: Due, error: string) =>
  asSystem(env, l.workspace_id, 'QORE', (c) =>
    c.sql(`update issue_links set error = $2, synced_at = now() where defect_id = $1 and ref = $3`, [
      l.defect_id,
      error.slice(0, 500),
      l.ref,
    ]),
  );

/** Asks each service about the issues that are due. Open ones every 15 minutes, closed ones every 6 hours. */
export async function syncIssues(env: Env, budgetMs = 8000) {
  const started = Date.now();
  const due = (await env.db.tx((sql) =>
    sql(
      `update issue_links l set next_sync_at = now() + case when l.state = 'done' then interval '6 hours' else interval '15 minutes' end
       from (select x.workspace_id, x.defect_id from issue_links x join defects d on d.id = x.defect_id join projects p on p.id = d.project_id
             where x.state <> 'creating' and x.connection_id is not null and x.next_sync_at <= now() and p.archived_at is null
             order by x.next_sync_at limit 20 for update of x skip locked) due
       where l.workspace_id = due.workspace_id and l.defect_id = due.defect_id
       returning l.workspace_id, l.defect_id, l.connection_id, l.ref, l.state`,
    ),
  )) as unknown as Due[];
  const groups = new Map<string, Due[]>();
  for (const l of due) groups.set(l.connection_id, [...(groups.get(l.connection_id) ?? []), l]);
  await Promise.all(
    [...groups.values()].map(async (links) => {
      const { workspace_id: ws, connection_id: id } = links[0];
      const inside = <T>(fn: (c: Ctx) => Promise<T>) => asSystem(env, ws, 'QORE', fn);
      try {
        const conn = await inside((c) => openConnection(c.sql, env, id)),
          t = tracker(env, conn);
        for (const [n, l] of links.entries()) {
          if (Date.now() - started > budgetMs) {
            // One slow server must not hold up everything else that runs in the background.
            await inside((c) =>
              c.sql(`update issue_links set next_sync_at = now() where defect_id = any($1)`, [
                links.slice(n).map((x) => x.defect_id),
              ]),
            );
            break;
          }
          try {
            await bringBack(env, l, t.service, await t.get(l.ref));
          } catch (e) {
            if (!(e instanceof ServiceError) || e.whole) throw e;
            await noteLink(env, l, e.message);
          }
        }
        await inside((c) =>
          c.sql(
            `update connections set last_error = null, checked_at = now() where id = $1 and last_error is not null`,
            [id],
          ),
        );
      } catch (e) {
        if (!(e instanceof ServiceError)) console.error('issue sync:', e);
        const wait = Math.max((e as ServiceError).retryAfter ?? 0, 1800);
        await inside(async (c) => {
          await c.sql(
            `update issue_links set next_sync_at = greatest(next_sync_at, now() + make_interval(secs => $2)) where connection_id = $1`,
            [id, wait],
          );
          await noteConnection(
            c.sql,
            id,
            e instanceof ServiceError ? e.message : 'QORE could not read this connection. Save its token again.',
          );
        });
      }
    }),
  );
}

export async function saveLink(c: Ctx, defectId: string, connectionId: string, i: Issue) {
  const [saved] = await c.sql(
    `insert into issue_links as l (workspace_id, defect_id, connection_id, ref, url, title, state, status, synced_at, next_sync_at)
     select $1, id, $3, $4, $5, $6, $7, $8, now(), now() + interval '15 minutes' from defects where id = $2
     on conflict (workspace_id, defect_id) do update set connection_id = excluded.connection_id, ref = excluded.ref, url = excluded.url, title = excluded.title,
       state = excluded.state, status = excluded.status, error = null, synced_at = now(), next_sync_at = excluded.next_sync_at, updated_at = now()
     returning defect_id`,
    [c.workspaceId, defectId, connectionId, i.ref, i.url, i.title.slice(0, 500), i.state, i.status.slice(0, 100)],
  );
  if (!saved) throw notFound('That defect');
  await c.sql(`update defects set external_url = $2, external_key = $3, updated_at = now() where id = $1`, [
    defectId,
    i.url,
    i.ref,
  ]);
}
