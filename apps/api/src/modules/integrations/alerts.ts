import { z } from 'zod';
import { inWorkspace } from '../../db/database.ts';
import { conflict, endpoint, invalid, notFound, patch, type Ctx, type Env, type Module } from '../../kernel.ts';
import { ALERT_EVENTS, ALERT_KINDS, type AlertEvent, type AlertPayload } from '@qore/shared/integrations';
import { noteConnection, openConnection } from '../connections.ts';
import { ServiceError } from './http.ts';
import { FinalError, send } from './senders.ts';

const idParams = z.object({ id: z.uuid() });
const EVENTS = ALERT_EVENTS.map((e) => e.key) as [AlertEvent, ...AlertEvent[]];
/** Minutes to wait after each failed try. After the last one the delivery is marked as failed. */
export const BACKOFF = [0.5, 2, 10, 60, 360];
const KEEP_DAYS = 30;

const cols = `a.id, a.connection_id as "connectionId", k.name as "connectionName", k.kind, a.project_id as "projectId", p.key as "projectKey", a.events, a.only_failures as "onlyFailures", a.enabled`;
const from = `alerts a join connections k on k.id = a.connection_id left join projects p on p.id = a.project_id`;
const deliveryCols = `d.id, k.name as "connectionName", k.kind, d.event, d.payload->>'summary' as summary, d.status, d.attempts, d.response_status as "responseStatus", d.error, d.payload, d.created_at as "createdAt", d.sent_at as "sentAt", case when d.status = 'waiting' then d.next_at end as "nextAt"`;
const deliveryFrom = `alert_deliveries d join connections k on k.id = d.connection_id`;

const body = z.object({
  connectionId: z.uuid('Choose where to send it.'),
  projectId: z.uuid().nullable(),
  events: z
    .array(z.enum(EVENTS))
    .min(1, 'Choose at least one thing to hear about.')
    .transform((l) => [...new Set(l)]),
  onlyFailures: z.boolean(),
  enabled: z.boolean(),
});
async function getAlert(c: Ctx, id: string) {
  const [a] = await c.sql(`select ${cols} from ${from} where a.id = $1`, [id]);
  if (!a) throw notFound('That alert');
  return a;
}
async function check(c: Ctx, b: { connectionId?: string; projectId?: string | null }) {
  if (
    b.connectionId &&
    !(await c.sql(`select 1 from connections where id = $1 and kind = any($2)`, [b.connectionId, ALERT_KINDS])).length
  )
    throw invalid('Choose a Slack or webhook connection.', { connectionId: 'Choose a Slack or webhook connection.' });
  if (b.projectId && !(await c.sql(`select 1 from projects where id = $1`, [b.projectId])).length)
    throw invalid('Choose a project.', { projectId: 'Choose a project.' });
}
const PAGES: Record<string, string> = { run: 'runs', defect: 'defects', case: 'cases' };
/** `ref` is a number, or for a case also KEY-12. */
function address(c: Ctx, slug: string, e: Parameters<Ctx['record']>[0]) {
  const base = `${c.env.publicUrl}/w/${slug}`;
  if (!e.projectKey) return base;
  const page = PAGES[e.type],
    n = /(\d+)$/.exec(e.ref ?? '')?.[1];
  return `${base}/${e.projectKey}/${page ? `${page}${n ? `/${n}` : ''}` : 'overview'}`;
}

interface Claimed {
  workspace_id: string;
  id: string;
  connection_id: string;
  event: string;
  payload: AlertPayload;
  attempts: number;
}
/** Sends what is waiting. A crash halfway leaves the row waiting, so a message can arrive twice but is never lost. */
export async function sendAlerts(env: Env, budgetMs = 4000) {
  const started = Date.now();
  let claimed: Claimed[];
  do {
    claimed = (await env.db.tx((sql) =>
      sql(
        // At most five per connection in a batch, so one that is slow or down can't hold up the rest. And five of each
        // workspace before six of any, so one with a long queue doesn't either.
        `with due as (
           select workspace_id, id, row_number() over (partition by connection_id order by next_at, created_at) as n
             , next_at, created_at
           from alert_deliveries where status = 'waiting' and next_at <= now()),
         fair as (
           select workspace_id, id, (row_number() over (partition by workspace_id order by next_at, created_at) - 1) / 5 as turn from due where n <= 5),
         picked as (
           select d.workspace_id, d.id from alert_deliveries d join fair on fair.workspace_id = d.workspace_id and fair.id = d.id
           where d.status = 'waiting' and d.next_at <= now() order by fair.turn, d.next_at limit 25 for update of d skip locked)
         update alert_deliveries d set attempts = d.attempts + 1, next_at = now() + interval '2 minutes'
         from picked where picked.workspace_id = d.workspace_id and picked.id = d.id
         returning d.workspace_id, d.id, d.connection_id, d.event, d.payload, d.attempts`,
      ),
    )) as unknown as Claimed[];
    await Promise.all(claimed.map((d) => deliver(env, d)));
  } while (claimed.length && Date.now() - started < budgetMs);
}
async function deliver(env: Env, d: Claimed) {
  let status: number | null = null,
    failure: ServiceError | null = null;
  try {
    // Every try records how it went, so one more than allowed means QORE itself stopped during the others.
    if (d.attempts > BACKOFF.length + 1) throw new FinalError('QORE stopped each time it tried to send this.');
    const conn = await inWorkspace(env.db, d.workspace_id, (sql) => openConnection(sql, env, d.connection_id));
    status = await send(env, conn, d);
  } catch (e) {
    if (e instanceof ServiceError) failure = e;
    else {
      console.error('alert delivery:', e);
      failure = new FinalError('QORE could not read this connection. Save its secret again.');
    }
    status = failure.upstream || null;
  }
  const minutes = BACKOFF[d.attempts - 1],
    over = !!failure && (failure instanceof FinalError || minutes === undefined);
  const wait = failure ? Math.max((minutes ?? 0) * 60, failure.retryAfter ?? 0) : 0;
  await inWorkspace(env.db, d.workspace_id, async (sql) => {
    await sql(
      `update alert_deliveries set status = $2, response_status = $3, error = $4, sent_at = case when $2 = 'sent' then now() end, next_at = now() + make_interval(secs => $5)
       where id = $1 and status = 'waiting' and attempts = $6`,
      [
        d.id,
        !failure ? 'sent' : over ? 'failed' : 'waiting',
        status,
        failure?.message.slice(0, 500) ?? null,
        wait,
        d.attempts,
      ],
    );
    if (failure) await noteConnection(sql, d.connection_id, failure.message);
    else
      await sql(
        `update connections set last_error = null, checked_at = now() where id = $1 and last_error is not null`,
        [d.connection_id],
      );
  });
}
let cleaned = 0;

export default {
  name: 'alerts',
  endpoints: [
    endpoint({
      method: 'get',
      path: '/alerts',
      tag: 'Integrations',
      summary: 'List alerts: which events go to Slack or a webhook',
      perm: 'integrations:write',
      handle: (c) => c.sql(`select ${cols} from ${from} order by a.created_at`),
    }),
    endpoint({
      method: 'post',
      path: '/alerts',
      tag: 'Integrations',
      summary: 'Send chosen events to Slack or a webhook',
      perm: 'integrations:write',
      body: body.extend({
        projectId: body.shape.projectId.default(null),
        onlyFailures: z.boolean().default(false),
        enabled: z.boolean().default(true),
      }),
      async handle(c) {
        const b = c.body,
          id = crypto.randomUUID();
        await check(c, b);
        await c.sql(
          `insert into alerts (workspace_id, id, connection_id, project_id, events, only_failures, enabled) values ($1,$2,$3,$4,$5,$6,$7)`,
          [c.workspaceId, id, b.connectionId, b.projectId, b.events, b.onlyFailures, b.enabled],
        );
        const a = await getAlert(c, id);
        await c.record({
          event: 'alert.created',
          summary: `added an alert to ${a.connectionName}`,
          type: 'integration',
          ref: id,
        });
        return a;
      },
    }),
    endpoint({
      method: 'patch',
      path: '/alerts/{id}',
      tag: 'Integrations',
      summary: 'Edit an alert, or turn it on or off',
      perm: 'integrations:write',
      params: idParams,
      body: body.partial(),
      async handle(c) {
        const b = c.body;
        await getAlert(c, c.params.id);
        await check(c, b);
        const u = patch({
          connection_id: b.connectionId,
          project_id: b.projectId,
          events: b.events,
          only_failures: b.onlyFailures,
          enabled: b.enabled,
        });
        await c.sql(`update alerts set ${u.set} where id = $1`, [c.params.id, ...u.values]);
        const a = await getAlert(c, c.params.id);
        await c.record({
          event: 'alert.updated',
          summary: `changed an alert to ${a.connectionName}`,
          type: 'integration',
          ref: a.id,
        });
        return a;
      },
    }),
    endpoint({
      method: 'delete',
      path: '/alerts/{id}',
      tag: 'Integrations',
      summary: 'Delete an alert',
      perm: 'integrations:write',
      params: idParams,
      async handle(c) {
        const a = await getAlert(c, c.params.id);
        await c.sql(`delete from alerts where id = $1`, [a.id]);
        await c.record({
          event: 'alert.deleted',
          summary: `deleted an alert to ${a.connectionName}`,
          type: 'integration',
          ref: a.id,
        });
      },
    }),
    endpoint({
      method: 'get',
      path: '/alert-deliveries',
      tag: 'Integrations',
      summary: `List messages sent to Slack and webhooks in the last ${KEEP_DAYS} days, newest first`,
      perm: 'integrations:write',
      query: z.object({
        status: z.enum(['waiting', 'sent', 'failed']).optional(),
        connection: z.uuid().optional(),
        limit: z.coerce.number().int().min(1).max(200).default(50),
      }),
      handle: (c) =>
        c.sql(
          `select ${deliveryCols} from ${deliveryFrom} where ($1::text is null or d.status = $1) and ($2::uuid is null or d.connection_id = $2) order by d.created_at desc, d.id limit $3`,
          [c.query.status ?? null, c.query.connection ?? null, c.query.limit],
        ),
    }),
    endpoint({
      method: 'post',
      path: '/alert-deliveries/{id}/retry',
      tag: 'Integrations',
      summary: 'Send a message again',
      perm: 'integrations:write',
      params: idParams,
      async handle(c) {
        const [d] = await c.sql(`select status, attempts, next_at from alert_deliveries where id = $1 for update`, [
          c.params.id,
        ]);
        if (!d) throw notFound('That message');
        if (d.status === 'sent') throw conflict('That message was already delivered.');
        await c.sql(
          `update alert_deliveries set status = 'waiting', attempts = 0, next_at = now(), error = null where id = $1`,
          [c.params.id],
        );
        const [out] = await c.sql(`select ${deliveryCols} from ${deliveryFrom} where d.id = $1`, [c.params.id]);
        return out;
      },
    }),
  ],
  async onEvent(c, e) {
    const d = (e.data ?? {}) as any,
      names: string[] = [e.event];
    if (e.event === 'result.recorded' && (d.failed || d.results?.some((r: any) => r.status === 'failed')))
      names.push('result.failed');
    if (!names.some((n) => (EVENTS as string[]).includes(n))) return;
    const quiet = e.event === 'run.finished' && !d.counts?.failed;
    const to = await c.sql(
      `select distinct connection_id from alerts where enabled and events && $1::text[] and (project_id is null or project_id = $2) and not (only_failures and $3)`,
      [names, e.projectId ?? null, quiet],
    );
    if (!to.length) return;
    const [w] = await c.sql(`select slug, name from workspaces`);
    const payload: AlertPayload = {
      event: e.event,
      at: new Date().toISOString(),
      workspace: w.name,
      project: e.projectKey ?? null,
      actor: { id: c.actor.userId, name: c.actor.name },
      summary: e.summary,
      url: address(c, w.slug, e),
      data: d,
    };
    await c.sql(
      `insert into alert_deliveries (workspace_id, connection_id, event, payload) select $1, unnest($2::uuid[]), $3, $4`,
      [c.workspaceId, to.map((r) => r.connection_id), e.event, JSON.stringify(payload)],
    );
  },
  async tick(env) {
    await sendAlerts(env);
    if (Date.now() - cleaned > 3_600_000) {
      cleaned = Date.now();
      await env.db.tx((sql) =>
        sql(
          `delete from alert_deliveries where created_at < now() - make_interval(days => $1) and status <> 'waiting'`,
          [KEEP_DAYS],
        ),
      );
    }
  },
} satisfies Module;
