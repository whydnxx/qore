import { z } from 'zod';
import {
  checkMember,
  commentOf,
  conflict,
  endpoint,
  findProject,
  invalid,
  notFound,
  numberParams,
  patch,
  person,
  projectParams,
  takeNumber,
  text,
  title,
  writableProject,
  type Ctx,
  type Module,
} from '../kernel.ts';
import { expandRunCases } from './library/steps.ts';
import { attachFiles, attachmentIds, filesOf } from './files/attachments.ts';
import { RESULT_STATUSES, type ResultStatus } from '@qore/shared/types';

const counted = ['passed', 'failed', 'blocked', 'skipped', 'untested']
  .map((s) => `'${s}', count(*) filter (where status = '${s}')`)
  .join(', ');
/** Needs the run aliased as r. */
export const runCols = `r.id, r.number, r.name, r.environment, r.status, r.source, r.plan_id as "planId", ${person('r.created_by')} as "createdBy", r.created_at as "createdAt", r.finished_at as "finishedAt",
  (select jsonb_build_object(${counted}, 'total', count(*)) from run_cases where run_id = r.id) as counts,
  coalesce((select string_agg(case when prev is not null and prev <> suite then '|' else '' end || left(status, 1), '' order by position) from (select status, suite, position, lag(suite) over (order by position) as prev from run_cases where run_id = r.id) x), '') as strip`;
const caseCols = `rc.id, rc.case_id as "caseId", rc.number, rc.variant, rc.title, rc.suite, rc.status, ${person('rc.assignee_id')} as assignee, coalesce(rc.snapshot->>'priority', 'medium') as priority,
  coalesce(rc.snapshot->>'preconditions', '') as preconditions, coalesce(rc.snapshot->'steps', '[]') as steps, ${commentOf('rc')} as comment, ${person('rc.tested_by')} as by, rc.tested_at as "updatedAt",
  coalesce((select jsonb_agg(d.number order by d.number) from defects d where d.run_case_id = rc.id), '[]') as defects`;

export async function findRun(c: Ctx, projectId: string, number: number) {
  const [r] = await c.sql(`select ${runCols}, r.description from runs r where r.project_id = $1 and r.number = $2`, [
    projectId,
    number,
  ]);
  if (!r) throw notFound('That run');
  return r;
}
export async function openRun(c: Ctx, projectId: string, number: number) {
  // Locking the run keeps "finish" and "record a result" from crossing.
  const [r] = await c.sql(
    `select id, number, name, status from runs where project_id = $1 and number = $2 for update`,
    [projectId, number],
  );
  if (!r) throw notFound('That run');
  if (r.status !== 'open') throw conflict('This run is finished. Reopen it to record more results.');
  return r;
}
export async function addCases(c: Ctx, runId: string, caseIds: string[], assigneeId: string | null = null) {
  await c.sql(
    `with recursive tree as (select id, name, position::text as sort, name as path, lpad(position::text, 6, '0') || id as ord from suites where parent_id is null
      union all select s.id, s.name, s.position::text, t.path || ' / ' || s.name, t.ord || '/' || lpad(s.position::text, 6, '0') || s.id from suites s join tree t on s.parent_id = t.id)
    insert into run_cases (workspace_id, run_id, case_id, position, number, title, suite, snapshot, assignee_id)
    select $1, $2, k.id, (select coalesce(max(position), 0) from run_cases where run_id = $2) + row_number() over (order by t.ord nulls first, k.position, k.number), k.number, k.title, coalesce(t.path, ''),
      jsonb_build_object('steps', k.steps, 'preconditions', k.preconditions, 'priority', k.priority, 'version', k.version, 'method', k.method, 'parameters', k.parameters), $4
    from cases k left join tree t on t.id = k.suite_id where k.id = any($3::uuid[]) and k.deleted_at is null on conflict do nothing`,
    [c.workspaceId, runId, caseIds, assigneeId],
  );
  await expandRunCases(c, runId);
}
interface NewResult {
  runCaseId: string;
  caseId: string | null;
  status: ResultStatus;
  comment?: string;
  durationMs?: number | null;
  attachmentIds?: string[];
}
async function saveResults(c: Ctx, projectId: string, runId: string, list: NewResult[]) {
  const rows = list.map(({ attachmentIds: _, ...r }) => ({ ...r, id: crypto.randomUUID() })),
    // A case can be there twice. Both results are kept, and the later one shows.
    last = new Map(rows.map((r) => [r.runCaseId, r]));
  await c.sql(
    `insert into results (workspace_id, id, run_id, run_case_id, case_id, status, comment, duration_ms, created_by, via, created_at)
    select $1, x.id, $2, x."runCaseId", x."caseId", x.status, coalesce(x.comment, ''), x."durationMs", $4, $5, clock_timestamp()
    from jsonb_to_recordset($3::jsonb) as x(id uuid, "runCaseId" uuid, "caseId" uuid, status text, comment text, "durationMs" int)`,
    [c.workspaceId, runId, JSON.stringify(rows), c.actor.userId, c.actor.via],
  );
  for (const [i, r] of list.entries()) await attachFiles(c, projectId, 'result', rows[i].id, r.attachmentIds);
  await c.sql(
    `update run_cases rc set status = x.status, comment = nullif(x.comment, ''), message_id = null, tested_by = $2, tested_at = clock_timestamp()
    from jsonb_to_recordset($1::jsonb) as x("runCaseId" uuid, status text, comment text) where rc.id = x."runCaseId"`,
    [JSON.stringify([...last.values()]), c.actor.userId],
  );
}
const past: Record<ResultStatus, string> = {
  passed: 'passed',
  failed: 'failed',
  blocked: 'blocked',
  skipped: 'skipped',
};

export default {
  name: 'runs',
  endpoints: [
    endpoint({
      method: 'get',
      path: '/projects/{project}/runs',
      tag: 'Test runs',
      summary: 'List runs, newest first',
      perm: 'view',
      params: projectParams,
      query: z.object({
        status: z.enum(['open', 'finished']).optional(),
        limit: z.coerce.number().int().min(1).max(100).default(50),
        before: z.coerce.number().int().optional().describe('Runs with a lower number than this'),
      }),
      async handle(c) {
        const p = await findProject(c, c.params.project);
        return c.sql(
          `select ${runCols} from runs r where r.project_id = $1 and ($2::text is null or r.status = $2) and ($4::int is null or r.number < $4) order by r.number desc limit $3`,
          [p.id, c.query.status ?? null, c.query.limit, c.query.before ?? null],
        );
      },
    }),
    endpoint({
      method: 'post',
      path: '/projects/{project}/runs',
      tag: 'Test runs',
      summary: 'Start a run from a plan, suites, chosen cases or every case',
      perm: 'runs:write',
      params: projectParams,
      body: z.object({
        name: title,
        description: text(5000).default(''),
        environment: text(100).default(''),
        planId: z.uuid().optional(),
        suiteIds: z.array(z.uuid()).optional(),
        caseIds: z.array(z.uuid()).max(5000).optional(),
        assigneeId: z.uuid().nullish(),
      }),
      async handle(c) {
        const p = await writableProject(c, c.params.project),
          b = c.body;
        await checkMember(c, b.assigneeId);
        if (
          b.planId &&
          !(await c.sql(`select 1 from plans where id = $1 and project_id = $2`, [b.planId, p.id])).length
        )
          throw notFound('That plan');
        const all = !b.planId && !b.suiteIds && !b.caseIds;
        const ids = (
          await c.sql(
            `select id from cases k where project_id = $1 and deleted_at is null and (
            id = any($2::uuid[]) or id in (select case_id from plan_cases where plan_id = $3)
            or suite_id in (with recursive d as (select id from suites where id = any($4::uuid[]) union select s.id from suites s join d on s.parent_id = d.id) select id from d)
            or ($5 and not exists (select 1 from workflows w where w.entity = 'case' and (w.definition->'statuses') @> jsonb_build_array(jsonb_build_object('key', k.status, 'category', 'done')))))`,
            [p.id, b.caseIds ?? [], b.planId ?? null, b.suiteIds ?? [], all],
          )
        ).map((r) => r.id);
        if (!ids.length) throw invalid('There are no test cases to run. Add some cases first.');
        const number = await takeNumber(c, p.id, 'run');
        const [r] = await c.sql(
          `insert into runs (workspace_id, project_id, number, name, description, environment, plan_id, created_by) values ($1,$2,$3,$4,$5,$6,$7,$8) returning id`,
          [c.workspaceId, p.id, number, b.name, b.description, b.environment, b.planId ?? null, c.actor.userId],
        );
        await addCases(c, r.id, ids, b.assigneeId ?? null);
        const out = await findRun(c, p.id, number);
        await c.record({
          event: 'run.created',
          summary: `started run ${number} ${b.name}`,
          type: 'run',
          ref: String(number),
          projectId: p.id,
          projectKey: p.key,
          data: { number, name: b.name, counts: out.counts },
        });
        return out;
      },
    }),
    endpoint({
      method: 'get',
      path: '/projects/{project}/runs/{number}',
      tag: 'Test runs',
      summary: 'Get a run with its cases',
      perm: 'view',
      params: numberParams,
      async handle(c) {
        const p = await findProject(c, c.params.project),
          r = await findRun(c, p.id, c.params.number);
        return {
          ...r,
          cases: await c.sql(`select ${caseCols} from run_cases rc where rc.run_id = $1 order by rc.position`, [r.id]),
        };
      },
    }),
    endpoint({
      method: 'patch',
      path: '/projects/{project}/runs/{number}',
      tag: 'Test runs',
      summary: 'Edit, finish or reopen a run',
      perm: 'runs:write',
      params: numberParams,
      body: z.object({
        name: title.optional(),
        description: text(5000).optional(),
        environment: text(100).optional(),
        status: z.enum(['open', 'finished']).optional(),
      }),
      async handle(c) {
        const p = await writableProject(c, c.params.project),
          [old] = await c.sql(`select id, name, status from runs where project_id = $1 and number = $2 for update`, [
            p.id,
            c.params.number,
          ]);
        if (!old) throw notFound('That run');
        const u = patch({
          name: c.body.name,
          description: c.body.description,
          environment: c.body.environment,
          status: c.body.status,
        });
        await c.sql(`update runs set ${u.set} where id = $1`, [old.id, ...u.values]);
        const flipped = c.body.status && c.body.status !== old.status;
        if (flipped)
          await c.sql(
            `update runs set finished_at = ${c.body.status === 'finished' ? 'now()' : 'null'} where id = $1`,
            [old.id],
          );
        const out = await findRun(c, p.id, c.params.number);
        const [event, verb] = !flipped
          ? ['run.updated', 'edited']
          : c.body.status === 'finished'
            ? ['run.finished', 'finished']
            : ['run.reopened', 'reopened'];
        await c.record({
          event,
          summary: `${verb} run ${c.params.number} ${out.name}`,
          type: 'run',
          ref: String(c.params.number),
          projectId: p.id,
          projectKey: p.key,
          data: { number: c.params.number, name: out.name, counts: out.counts },
        });
        return out;
      },
    }),
    endpoint({
      method: 'delete',
      path: '/projects/{project}/runs/{number}',
      tag: 'Test runs',
      summary: 'Delete a run and its results',
      perm: 'delete',
      params: numberParams,
      async handle(c) {
        const p = await writableProject(c, c.params.project),
          [r] = await c.sql(`delete from runs where project_id = $1 and number = $2 returning name`, [
            p.id,
            c.params.number,
          ]);
        if (!r) throw notFound('That run');
        await c.record({
          event: 'run.deleted',
          summary: `deleted run ${c.params.number} ${r.name}`,
          type: 'run',
          projectId: p.id,
          projectKey: p.key,
        });
      },
    }),
    endpoint({
      method: 'post',
      path: '/projects/{project}/runs/{number}/results',
      tag: 'Results',
      summary: 'Record results',
      perm: 'execute',
      params: numberParams,
      body: z.object({
        results: z
          .array(
            z.object({
              case: z.number().int().describe('The case number'),
              variant: z
                .number()
                .int()
                .min(0)
                .optional()
                .describe('For a case with parameters: which set of values, from 0. Leave out for all of them'),
              status: z.enum(RESULT_STATUSES),
              comment: text(20_000).optional(),
              durationMs: z.number().int().min(0).nullish(),
              attachmentIds: attachmentIds.optional(),
            }),
          )
          .min(1)
          .max(1000),
      }),
      async handle(c) {
        const p = await writableProject(c, c.params.project),
          run = await openRun(c, p.id, c.params.number);
        const rows = await c.sql(
          `select id, case_id, number, variant, title from run_cases where run_id = $1 and number = any($2::int[]) order by variant`,
          [run.id, c.body.results.map((r) => r.case)],
        );
        const byCase = new Map<number, typeof rows>();
        for (const x of rows) byCase.set(x.number, [...(byCase.get(x.number) ?? []), x]);
        const rowsOf = (r: { case: number; variant?: number }) =>
          (byCase.get(r.case) ?? []).filter((x) => r.variant === undefined || x.variant === r.variant);
        // A result without a variant is saved for every set of values.
        if (c.body.results.reduce((n, r) => n + rowsOf(r).length, 0) > 10_000)
          throw invalid('These come to more than 10,000 results with every set of values. Send them in parts.');
        const targets = c.body.results.flatMap((r) => {
          const found = rowsOf(r);
          if (!found.length) throw invalid(`Case ${p.key}-${r.case} is not in this run.`);
          // A file belongs to one result, so it goes with the first when a result covers several entries.
          return found.map((row, i) => ({ r: i ? { ...r, attachmentIds: undefined } : r, row }));
        });
        await saveResults(
          c,
          p.id,
          run.id,
          targets.map(({ r, row }) => ({
            runCaseId: row.id,
            caseId: row.case_id,
            status: r.status,
            comment: r.comment,
            durationMs: r.durationMs,
            attachmentIds: r.attachmentIds,
          })),
        );
        const { r: first, row: t } = targets[0];
        await c.record({
          event: 'result.recorded',
          summary:
            c.body.results.length === 1
              ? `${past[first.status]} ${t.title} in run ${run.number}`
              : `recorded ${c.body.results.length} results in run ${run.number}`,
          type: 'run',
          ref: String(run.number),
          projectId: p.id,
          projectKey: p.key,
          data: {
            run: run.number,
            failed: targets.filter(({ r }) => r.status === 'failed').length,
            results: targets.slice(0, 50).map(({ r, row }) => ({ case: r.case, title: row.title, status: r.status })),
          },
        });
        return findRun(c, p.id, run.number);
      },
    }),
    endpoint({
      method: 'get',
      path: '/projects/{project}/runs/{number}/cases/{case}/results',
      tag: 'Results',
      summary: 'List every result for a case in a run',
      perm: 'view',
      params: numberParams.extend({ case: z.coerce.number().int() }),
      query: z.object({ variant: z.coerce.number().int().optional() }),
      async handle(c) {
        const p = await findProject(c, c.params.project),
          r = await findRun(c, p.id, c.params.number);
        return c.sql(
          `select x.id, x.status, ${commentOf('x')} as comment, x.duration_ms as "durationMs", ${person('x.created_by')} as by, x.via, x.created_at as at, ${filesOf('result', 'x.id')} as files from results x join run_cases rc on rc.id = x.run_case_id where x.run_id = $1 and rc.number = $2 and ($3::int is null or rc.variant = $3) order by x.created_at desc limit 100`,
          [r.id, c.params.case, c.query.variant ?? null],
        );
      },
    }),
    endpoint({
      method: 'post',
      path: '/projects/{project}/runs/{number}/assign',
      tag: 'Test runs',
      summary: 'Assign cases in a run',
      perm: 'runs:write',
      params: numberParams,
      body: z.object({
        cases: z.array(z.number().int()).min(1).max(5000),
        variant: z.number().int().optional(),
        assigneeId: z.uuid().nullable(),
      }),
      async handle(c) {
        const p = await writableProject(c, c.params.project),
          run = await openRun(c, p.id, c.params.number);
        await checkMember(c, c.body.assigneeId);
        await c.sql(
          `update run_cases set assignee_id = $3 where run_id = $1 and number = any($2::int[]) and ($4::int is null or variant = $4)`,
          [run.id, c.body.cases, c.body.assigneeId, c.body.variant ?? null],
        );
        await c.record({
          event: 'run.assigned',
          summary: `assigned ${c.body.cases.length} case${c.body.cases.length === 1 ? '' : 's'} in run ${run.number}`,
          type: 'run',
          ref: String(run.number),
          projectId: p.id,
          projectKey: p.key,
          data: { number: run.number, assigneeId: c.body.assigneeId },
        });
      },
    }),
  ],
} satisfies Module;
