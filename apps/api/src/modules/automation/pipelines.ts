import { z } from 'zod';
import { inWorkspace } from '../../db/database.ts';
import {
  LIVE_CHANNEL,
  conflict,
  endpoint,
  findProject,
  invalid,
  live,
  notFound,
  numberParams,
  patch,
  person,
  projectParams,
  text,
  writableProject,
  type Ctx,
  type Endpoint,
  type Env,
} from '../../kernel.ts';
import { noteConnection, openConnection } from '../connections.ts';
import { addCases, openRun } from '../runs.ts';
import { PIPELINE_PROVIDERS, RUN_INPUT, isActive, type PipelineRun } from '@qore/shared/automation';
import { newCiRun, nudge } from './ingest.ts';
import { PipelineError, providerFor, type Started } from './providers.ts';

const active = `('starting','queued','running')`;
const runCols = `x.id, x.pipeline_id as "pipelineId", x.name, x.provider, (select number from runs where id = x.run_id) as "runNumber", x.status, x.ref, x.url, x.error, ${person('x.created_by')} as by, x.created_at as "createdAt", x.finished_at as "finishedAt"`;
const cols = `p.id, p.name, p.provider, p.connection_id as "connectionId", (select name from connections where id = p.connection_id) as "connectionName", p.repository, p.workflow, p.ref, p.run_input as "runInput", p.inputs, p.environment,
  (select to_jsonb(l) from (select ${runCols} from pipeline_runs x where x.pipeline_id = p.id order by x.created_at desc limit 1) l) as last`;
const idParams = projectParams.extend({ id: z.uuid() });

const noDots = (s: string) => !s.split('/').some((x) => x === '.' || x === '..' || !x);
const repository = z
  .string()
  .trim()
  .max(300)
  // People paste the address from the browser.
  .transform((s) => s.replace(/^https?:\/\/[^/]+\//, '').replace(/(\.git)?\/*$/, ''))
  .refine((s) => /^[\w.-]+(\/[\w.-]+)*$/.test(s) && noDots(s), 'Enter it as group/name.');
const ref = z
  .string()
  .trim()
  .min(1, 'Enter a branch or tag.')
  .max(200)
  .refine((s) => /^[^\s~^:?*[\\]+$/.test(s) && !s.includes('..'), 'Enter a branch or tag name.');
const inputName = /^[A-Za-z_][\w-]{0,99}$/;
const fields = z.object({
  name: z.string().trim().min(1, 'Enter a name.').max(100),
  provider: z.enum(PIPELINE_PROVIDERS),
  connectionId: z.uuid('Choose a connection.'),
  repository,
  workflow: text(200).refine((s) => !s || /^[\w.-]+\.ya?ml$/.test(s), 'Enter the file name, such as e2e.yml.'),
  ref,
  runInput: z
    .string()
    .trim()
    .refine((s) => !s || inputName.test(s), 'Use letters, numbers, - and _.')
    .describe('The input or variable that carries the run number. Empty sends none'),
  inputs: z
    .record(z.string().regex(inputName, 'Use letters, numbers, - and _.'), z.string().max(2000))
    .refine((v) => Object.keys(v).length <= 20, 'Use up to 20 values.'),
  environment: text(100),
});

async function get(c: Ctx, projectId: string, id: string) {
  const [p] = await c.sql(`select ${cols} from pipelines p where p.id = $1 and p.project_id = $2`, [id, projectId]);
  if (!p) throw notFound('That pipeline');
  return p;
}
async function check(c: Ctx, b: { provider: string; connectionId: string | null; workflow?: string }) {
  const [conn] = await c.sql(`select kind from connections where id = $1`, [b.connectionId]);
  if (!conn || conn.kind !== b.provider)
    throw invalid('Choose a connection.', { connectionId: 'Choose a connection to that service.' });
  if (b.provider === 'github' && !b.workflow)
    throw invalid('Enter the workflow.', { workflow: 'Enter the file name, such as e2e.yml.' });
}
async function startedRow(c: Ctx, id: string): Promise<PipelineRun> {
  const [r] = await c.sql(`select ${runCols} from pipeline_runs x where x.id = $1`, [id]);
  return r as PipelineRun;
}
/** The first look is soon, then they spread out as a pipeline grows old. */
const nextLook = `now() + case when created_at > now() - interval '10 minutes' then interval '10 seconds' when created_at > now() - interval '1 hour' then interval '30 seconds' else interval '2 minutes' end`;
const saveState = (sql: Ctx['sql'], id: string, s: Started) =>
  sql(
    `update pipeline_runs set status = $2, external_id = coalesce($3, external_id), url = coalesce($4, url), error = null, misses = 0, next_check_at = ${nextLook},
     finished_at = case when $2 in ${active} then null else now() end where id = $1 and status in ${active}`,
    [id, s.status, s.externalId, s.url],
  );
const giveUp = (sql: Ctx['sql'], id: string, message: string) =>
  sql(
    `update pipeline_runs set status = 'error', error = $2, finished_at = now() where id = $1 and status in ${active}`,
    [id, message],
  );
const why = (e: unknown) => {
  if (e instanceof PipelineError) return e.message;
  console.error('pipeline:', e);
  return 'Something went wrong on our side. Try again.';
};

const START_FROM = ['run', 'plan', 'automated', 'empty'] as const;
export const pipelineEndpoints: Endpoint[] = [
  endpoint({
    method: 'get',
    path: '/projects/{project}/pipelines',
    tag: 'Automation',
    summary: 'List pipelines',
    perm: 'view',
    params: projectParams,
    async handle(c) {
      const p = await findProject(c, c.params.project);
      return c.sql(`select ${cols} from pipelines p where p.project_id = $1 order by lower(p.name)`, [p.id]);
    },
  }),
  endpoint({
    method: 'post',
    path: '/projects/{project}/pipelines',
    tag: 'Automation',
    summary: 'Add a GitHub Actions workflow or GitLab pipeline that QORE can start',
    perm: 'integrations:write',
    params: projectParams,
    body: fields.partial({ workflow: true, runInput: true, inputs: true, environment: true }),
    async handle(c) {
      const p = await writableProject(c, c.params.project),
        b = c.body;
      await check(c, b);
      const [r] = await c.sql(
        `insert into pipelines (workspace_id, project_id, name, provider, connection_id, repository, workflow, ref, run_input, inputs, environment, created_by) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) returning id`,
        [
          c.workspaceId,
          p.id,
          b.name,
          b.provider,
          b.connectionId,
          b.repository,
          b.provider === 'github' ? b.workflow : '',
          b.ref,
          b.runInput ?? RUN_INPUT,
          JSON.stringify(b.inputs ?? {}),
          b.environment ?? '',
          c.actor.userId,
        ],
      );
      await c.record({
        event: 'pipeline.created',
        summary: `added the pipeline ${b.name}`,
        type: 'pipeline',
        ref: r.id,
        projectId: p.id,
        projectKey: p.key,
      });
      return get(c, p.id, r.id);
    },
  }),
  endpoint({
    method: 'patch',
    path: '/projects/{project}/pipelines/{id}',
    tag: 'Automation',
    summary: 'Edit a pipeline',
    perm: 'integrations:write',
    params: idParams,
    body: fields.partial(),
    async handle(c) {
      const p = await writableProject(c, c.params.project),
        old = await get(c, p.id, c.params.id),
        b = c.body;
      await check(c, {
        provider: b.provider ?? old.provider,
        connectionId: b.connectionId ?? old.connectionId,
        workflow: b.workflow ?? old.workflow,
      });
      const u = patch({
        name: b.name,
        provider: b.provider,
        connection_id: b.connectionId,
        repository: b.repository,
        workflow: b.workflow,
        ref: b.ref,
        run_input: b.runInput,
        inputs: b.inputs && JSON.stringify(b.inputs),
        environment: b.environment,
      });
      await c.sql(`update pipelines set ${u.set} where id = $1`, [old.id, ...u.values]);
      await c.record({
        event: 'pipeline.updated',
        summary: `edited the pipeline ${b.name ?? old.name}`,
        type: 'pipeline',
        ref: old.id,
        projectId: p.id,
        projectKey: p.key,
      });
      return get(c, p.id, old.id);
    },
  }),
  endpoint({
    method: 'delete',
    path: '/projects/{project}/pipelines/{id}',
    tag: 'Automation',
    summary: 'Remove a pipeline from QORE. The one in GitHub or GitLab is kept',
    perm: 'integrations:write',
    params: idParams,
    async handle(c) {
      const p = await writableProject(c, c.params.project),
        [r] = await c.sql(`delete from pipelines where id = $1 and project_id = $2 returning name`, [
          c.params.id,
          p.id,
        ]);
      if (!r) throw notFound('That pipeline');
      await c.record({
        event: 'pipeline.deleted',
        summary: `removed the pipeline ${r.name}`,
        type: 'pipeline',
        projectId: p.id,
        projectKey: p.key,
      });
    },
  }),
  endpoint({
    method: 'get',
    path: '/projects/{project}/pipeline-options',
    tag: 'Automation',
    summary: 'Look up the branches and workflows of a repository',
    perm: 'integrations:write',
    params: projectParams,
    query: z.object({ connectionId: z.uuid(), repository }),
    async handle(c) {
      await findProject(c, c.params.project);
      const conn = await openConnection(c.sql, c.env, c.query.connectionId);
      if (!(PIPELINE_PROVIDERS as readonly string[]).includes(conn.kind)) throw notFound('That connection');
      return async () => {
        try {
          return await providerFor(c.env, conn).options(c.query.repository);
        } catch (e) {
          const m = why(e);
          throw invalid(m, { repository: m });
        }
      };
    },
  }),
  endpoint({
    method: 'post',
    path: '/projects/{project}/pipelines/{id}/start',
    tag: 'Automation',
    summary: 'Start a pipeline for an open run, or for a new run made from a plan or the automated cases',
    perm: 'runs:write',
    params: idParams,
    body: z.object({
      from: z.enum(START_FROM),
      runNumber: z.number().int().positive().optional().describe('With "run"'),
      planId: z.uuid().optional().describe('With "plan"'),
      name: text(300).optional().describe('A name for the new run'),
      environment: text(100).optional(),
      ref: ref.optional().describe('Another branch or tag than usual'),
    }),
    async handle(c) {
      const p = await writableProject(c, c.params.project),
        b = c.body,
        pipe = await get(c, p.id, c.params.id);
      if (!pipe.connectionId)
        throw conflict(`The connection ${pipe.name} used was deleted. Ask an admin to choose another.`);
      const conn = await openConnection(c.sql, c.env, pipe.connectionId);
      let run: { id: string; number: number; name: string };
      if (b.from === 'run') {
        if (!b.runNumber) throw invalid('Choose a run.', { runNumber: 'Choose a run.' });
        run = (await openRun(c, p.id, b.runNumber)) as any;
      } else {
        let caseIds: string[] = [],
          people = false,
          plan: { id: string; name: string } | undefined;
        if (b.from === 'plan') {
          [plan] = (await c.sql(`select id, name from plans where id = $1 and project_id = $2`, [
            b.planId ?? null,
            p.id,
          ])) as any;
          if (!plan) throw invalid('Choose a plan.', { planId: 'Choose a plan.' });
          const cases = await c.sql(
            `select k.id, k.method from plan_cases x join cases k on k.id = x.case_id where x.plan_id = $1 and k.deleted_at is null`,
            [plan.id],
          );
          caseIds = cases.map((k) => k.id);
          people = cases.some((k) => k.method === 'manual');
          if (!caseIds.length) throw invalid('That plan has no cases.', { planId: 'That plan has no cases.' });
        } else if (b.from === 'automated') {
          caseIds = (
            await c.sql(
              `select id from cases where project_id = $1 and deleted_at is null and method = 'automated' and not exists (select 1 from workflows w where w.entity = 'case' and (w.definition->'statuses') @> jsonb_build_array(jsonb_build_object('key', cases.status, 'category', 'done')))`,
              [p.id],
            )
          ).map((r) => r.id);
          if (!caseIds.length) throw invalid('No case is marked as automated yet.');
        }
        run = await newCiRun(c, p, {
          name: b.name || plan?.name || pipe.name,
          environment: b.environment ?? pipe.environment,
          // Someone still has to test the manual cases, so the pipeline must not finish this run.
          source: people ? 'manual' : 'ci',
        });
        if (plan) await c.sql(`update runs set plan_id = $2 where id = $1`, [run.id, plan.id]);
        if (caseIds.length) await addCases(c, run.id, caseIds);
        await c.record({
          event: 'run.created',
          summary: `started run ${run.number} ${run.name}`,
          type: 'run',
          ref: String(run.number),
          projectId: p.id,
          projectKey: p.key,
          data: { number: run.number, name: run.name },
        });
      }
      const target = { repository: pipe.repository, workflow: pipe.workflow, ref: b.ref ?? pipe.ref };
      const [row] = await c.sql(
        `insert into pipeline_runs (workspace_id, project_id, run_id, pipeline_id, connection_id, name, provider, repository, workflow, ref, created_by) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) returning id`,
        [
          c.workspaceId,
          p.id,
          run.id,
          pipe.id,
          conn.id,
          pipe.name,
          pipe.provider,
          target.repository,
          target.workflow,
          target.ref,
          c.actor.userId,
        ],
      );
      await c.record({
        event: 'pipeline.started',
        summary: `started ${pipe.name} for run ${run.number}`,
        type: 'run',
        ref: String(run.number),
        projectId: p.id,
        projectKey: p.key,
        data: { pipeline: pipe.name, run: run.number },
      });
      const inputs = { ...pipe.inputs, ...(pipe.runInput && { [pipe.runInput]: String(run.number) }) };
      // A failed start is an answer too: the run exists, and shows why with a way to try again.
      return async () => {
        const out = await providerFor(c.env, conn)
          .start(target, inputs)
          .then(
            (s) => ({ s }),
            (e) => ({ message: why(e), refused: e instanceof PipelineError && e.status === 401 }),
          );
        return c.again(async (c2) => {
          if ('s' in out) await saveState(c2.sql, row.id, out.s);
          else {
            await giveUp(c2.sql, row.id, out.message);
            if (out.refused) await noteConnection(c2.sql, conn.id, out.message);
          }
          await nudge(c2, p, 'pipeline.updated', String(run.number));
          return startedRow(c2, row.id);
        });
      };
    },
  }),
  endpoint({
    method: 'get',
    path: '/projects/{project}/runs/{number}/pipelines',
    tag: 'Automation',
    summary: 'List the pipelines started for a run',
    perm: 'view',
    params: numberParams,
    async handle(c) {
      const p = await findProject(c, c.params.project);
      return c.sql(
        `select ${runCols} from pipeline_runs x join runs r on r.id = x.run_id where r.project_id = $1 and r.number = $2 order by x.created_at desc`,
        [p.id, c.params.number],
      );
    },
  }),
  endpoint({
    method: 'post',
    path: '/projects/{project}/pipeline-runs/{id}/cancel',
    tag: 'Automation',
    summary: 'Stop a pipeline that is under way',
    perm: 'runs:write',
    params: idParams,
    async handle(c) {
      const p = await writableProject(c, c.params.project),
        [x] = await c.sql(`select * from pipeline_runs where id = $1 and project_id = $2`, [c.params.id, p.id]);
      if (!x) throw notFound('That pipeline');
      if (!isActive(x.status)) throw conflict('That pipeline has already ended.');
      if (!x.connection_id || !x.external_id)
        throw conflict('QORE does not know which pipeline this is yet. Try again in a moment, or stop it there.');
      const conn = await openConnection(c.sql, c.env, x.connection_id);
      return async () => {
        try {
          await providerFor(c.env, conn).cancel(x as any, x.external_id);
        } catch (e) {
          throw conflict(why(e));
        }
        return c.again(async (c2) => {
          // It stops when its jobs do. The next look says when.
          await c2.sql(`update pipeline_runs set next_check_at = now() + interval '3 seconds' where id = $1`, [x.id]);
          const [{ number }] = await c2.sql(`select number from runs where id = $1`, [x.run_id]);
          await c2.record({
            event: 'pipeline.stopped',
            summary: `stopped ${x.name} for run ${number}`,
            type: 'run',
            ref: String(number),
            projectId: p.id,
            projectKey: p.key,
          });
          return startedRow(c2, x.id);
        });
      };
    },
  }),
];

/** Workspaces whose pipelines are being looked up. Two lookups at once can take the same workflow run for theirs. */
const asking = new Set<string>();
/** A row is claimed for a minute, and one lookup can take 15 seconds. */
const TURN_MS = 30_000;

/**
 * Asks GitHub and GitLab how the pipelines QORE started are doing. Every workspace has a queue of its own, and one that
 * takes long is left to finish by itself, so the others are asked about in time.
 */
export async function followPipelines(env: Env, waitMs = 5000) {
  // Moving next_check_at claims the rows, so other servers leave them alone while this one asks.
  const due = await env.db.tx((sql) =>
    sql(
      `with due as (
        select workspace_id, id, row_number() over (partition by workspace_id order by next_check_at) as n
        from pipeline_runs where status in ${active} and next_check_at <= now() and workspace_id <> all($1::uuid[])),
      picked as (
        select x.workspace_id, x.id from pipeline_runs x join due on due.workspace_id = x.workspace_id and due.id = x.id
        where due.n <= 10 and x.status in ${active} and x.next_check_at <= now() order by due.n, x.next_check_at limit 50 for update of x skip locked)
      update pipeline_runs x set next_check_at = now() + interval '1 minute' from picked
      where picked.workspace_id = x.workspace_id and picked.id = x.id
      returning x.id, x.workspace_id, x.project_id, x.run_id, x.connection_id, x.repository, x.workflow, x.ref, x.status, x.external_id, x.misses, x.created_at`,
      [[...asking]],
    ),
  );
  const queues = [...new Set(due.map((x) => x.workspace_id as string))].map(async (id) => {
    asking.add(id);
    await followAll(
      env,
      id,
      due.filter((x) => x.workspace_id === id),
    )
      .catch((e) => console.error('pipeline:', e))
      .finally(() => asking.delete(id));
  });
  let timer: ReturnType<typeof setTimeout>;
  await Promise.race([Promise.all(queues), new Promise((r) => (timer = setTimeout(r, waitMs)))]);
  clearTimeout(timer!);
}
async function followAll(env: Env, workspaceId: string, rows: Record<string, any>[]) {
  const started = Date.now(),
    silent = new Set<string>(),
    skipped: string[] = [];
  const one = async (x: Record<string, any>) => {
    const answered = await follow(env, x).catch((e) => (console.error('pipeline:', e), true));
    if (!answered) silent.add(x.connection_id);
  };
  await Promise.all(rows.filter((x) => x.external_id).map(one));
  // These still have to find out which workflow run is theirs, so they take turns, oldest first.
  for (const x of rows.filter((d) => !d.external_id).sort((a, b) => a.created_at.localeCompare(b.created_at)))
    if (silent.has(x.connection_id) || Date.now() - started > TURN_MS) skipped.push(x.id);
    else await one(x);
  if (skipped.length)
    await inWorkspace(env.db, workspaceId, (sql) =>
      sql(`update pipeline_runs set next_check_at = now() + interval '15 seconds' where id = any($1::uuid[])`, [
        skipped,
      ]),
    );
}
/** Looks one up and saves what it finds. False when the server gave no answer at all. */
async function follow(env: Env, x: Record<string, any>): Promise<boolean> {
  const within = <T>(fn: (sql: Ctx['sql']) => Promise<T>) => inWorkspace(env.db, x.workspace_id, fn);
  const tell = async (sql: Ctx['sql']) => {
    const [r] = await sql(`select p.key, r.number from runs r join projects p on p.id = r.project_id where r.id = $1`, [
      x.run_id,
    ]);
    if (r)
      await sql(`select pg_notify($1, $2)`, [
        LIVE_CHANNEL,
        live(x.workspace_id, { type: 'pipeline.updated', projectKey: r.key, ref: String(r.number) }),
      ]);
  };
  const stop = async (message: string) => {
    await within(async (sql) => {
      await giveUp(sql, x.id, message);
      await tell(sql);
    });
    return true;
  };
  if (x.status === 'starting')
    return stop('QORE stopped while starting this. Check whether it started, then try again.');
  if (!x.connection_id) return stop('The connection was deleted, so QORE no longer follows this pipeline.');
  if (Date.now() - Date.parse(x.created_at) > 24 * 3600_000)
    return stop('Still under way after a day, so QORE stopped following it.');
  const { conn, taken } = await within(async (sql) => ({
    conn: await openConnection(sql, env, x.connection_id),
    taken: x.external_id
      ? []
      : (
          await sql(`select external_id from pipeline_runs where repository = $1 and external_id is not null`, [
            x.repository,
          ])
        ).map((r) => r.external_id as string),
  }));
  let answered = false;
  try {
    const s = await providerFor(env, conn).look(x as any, x.external_id, x.created_at, taken);
    answered = true;
    if (!s) throw new PipelineError('It did not appear in the list of workflow runs.');
    await within(async (sql) => {
      await saveState(sql, x.id, s);
      if (s.status !== x.status || !x.external_id) await tell(sql);
    });
  } catch (e) {
    answered ||= e instanceof PipelineError && e.status > 0;
    const temporary = !(e instanceof PipelineError) || e.temporary;
    if (!temporary || x.misses >= 15) return stop(why(e));
    await within((sql) =>
      sql(
        `update pipeline_runs set misses = misses + 1, next_check_at = now() + least(misses + 1, 10) * interval '15 seconds' where id = $1`,
        [x.id],
      ),
    );
  }
  return answered;
}
