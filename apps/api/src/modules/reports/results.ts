import { z } from 'zod';
import { commentOf, endpoint, findProject, invalid, person, projectParams, type Ctx } from '../../kernel.ts';
import type { ReportFilter, ResultsReport } from '@qore/shared/reports';

const zone = z
  .string()
  .max(60)
  .default('UTC')
  .refine((tz) => {
    try {
      new Intl.DateTimeFormat('en', { timeZone: tz });
      return true;
    } catch {
      return false;
    }
  }, 'That time zone is not known.');
export const filterShape = {
  from: z.iso.date('Enter a date.'),
  to: z.iso.date('Enter a date.'),
  environment: z.string().max(200).optional(),
  planId: z.uuid().optional(),
  source: z.enum(['manual', 'ci']).optional(),
};
const query = z.object({ ...filterShape, tz: zone });
type Query = ReportFilter & { tz: string };

/** Results in the period, joined to their run and limited by the filter. $1 to $7 are always these seven values. */
const scope = `results x join runs r on r.id = x.run_id
  where r.project_id = $1 and x.created_at >= ($2::date::timestamp at time zone $4) and x.created_at < (($3::date + 1)::timestamp at time zone $4)
    and ($5::text is null or r.environment = $5) and ($6::uuid is null or r.plan_id = $6) and ($7::text is null or r.source = $7)`;
const values = (projectId: string, q: Query) => [
  projectId,
  q.from,
  q.to,
  q.tz,
  q.environment ?? null,
  q.planId ?? null,
  q.source ?? null,
];
const tally = ['passed', 'failed', 'blocked', 'skipped']
  .map((s) => `count(*) filter (where x.status = '${s}')::int as ${s}`)
  .join(', ');
function checkPeriod(q: Query) {
  if (q.from > q.to) throw invalid('The first day is after the last one.', { to: 'Pick a later day.' });
  if ((Date.parse(q.to) - Date.parse(q.from)) / 864e5 > 366)
    throw invalid('Choose a period of a year or less.', { from: 'Pick a later day.' });
}

async function report(c: Ctx, projectId: string, q: Query): Promise<ResultsReport> {
  const v = values(projectId, q),
    done = `(select array_agg(s->>'key') from workflows w, jsonb_array_elements(w.definition->'statuses') s where w.entity = 'defect' and s->>'category' = 'done')::text[]`;
  const [totals] = await c.sql(
    `select ${tally}, count(*)::int as total, count(distinct x.run_id)::int as runs, count(distinct x.case_id)::int as cases from ${scope}`,
    v,
  );
  const days = await c.sql(
    `with span as (select to_char(d, 'YYYY-MM-DD') as day from generate_series($2::date, $3::date, interval '1 day') d),
      hits as (select to_char(x.created_at at time zone $4, 'YYYY-MM-DD') as day, ${tally} from ${scope} group by 1),
      opened as (select to_char(created_at at time zone $4, 'YYYY-MM-DD') as day, count(*)::int as n from defects where project_id = $1 group by 1),
      closed as (select to_char(a.created_at at time zone $4, 'YYYY-MM-DD') as day, count(distinct a.subject_ref)::int as n from activity a where a.project_id = $1 and a.event = 'defect.moved' and a.data->>'status' = any(${done}) group by 1)
    select span.day, coalesce(passed, 0) as passed, coalesce(failed, 0) as failed, coalesce(blocked, 0) as blocked, coalesce(skipped, 0) as skipped, coalesce(opened.n, 0) as opened, coalesce(closed.n, 0) as closed
    from span left join hits using (day) left join opened using (day) left join closed using (day) order by span.day`,
    v,
  );
  const suites = await c.sql(
    `select coalesce(nullif(split_part(rc.suite, ' / ', 1), ''), 'No suite') as name, ${tally} from ${scope.replace(' where', ' join run_cases rc on rc.id = x.run_case_id where')} group by 1 order by count(*) desc limit 30`,
    v,
  );
  const people = await c.sql(
    `select ${person('x.created_by')} as person, case when x.created_by is null then coalesce(x.via, 'API') end as via, ${tally} from ${scope} group by x.created_by, 2 order by count(*) desc limit 30`,
    v,
  );
  const defects = await c.sql(
    `select severity, count(*) filter (where status <> all(${done}))::int as open, count(*) filter (where status = any(${done}))::int as closed from defects where project_id = $1 group by 1 order by array_position(array['critical','major','minor','trivial'], severity)`,
    [projectId],
  );
  const slowest = await c.sql(
    `select k.number, k.title, round(avg(x.duration_ms) / 1000.0, 1)::float8 as seconds, count(*)::int as runs from ${scope.replace(' where', ' join cases k on k.id = x.case_id where')} and x.duration_ms is not null and k.deleted_at is null group by k.number, k.title order by avg(x.duration_ms) desc limit 8`,
    v,
  );
  const environments = await c.sql(
    `select distinct environment from runs where project_id = $1 and environment <> '' order by 1 limit 100`,
    [projectId],
  );
  return {
    totals,
    days,
    suites,
    people,
    defects,
    slowest,
    environments: environments.map((e) => e.environment),
  } as ResultsReport;
}
// A spreadsheet runs a cell that starts with one of these as a formula, and titles are typed by people.
const cell = (v: unknown) => {
  const s = v == null ? '' : v instanceof Date ? v.toISOString() : String(v);
  return `"${(/^[=+\-@\t\r]/.test(s) ? `'${s}` : s).replace(/"/g, '""')}"`;
};
export const csv = (head: string[], rows: unknown[][]) =>
  [head, ...rows].map((r) => r.map(cell).join(',')).join('\r\n') + '\r\n';

export const results = [
  endpoint({
    method: 'get',
    path: '/projects/{project}/reports/results',
    tag: 'Reports',
    summary: 'Report on results in a period',
    perm: 'view',
    params: projectParams,
    query,
    async handle(c) {
      checkPeriod(c.query);
      return report(c, (await findProject(c, c.params.project)).id, c.query);
    },
  }),
  endpoint({
    method: 'get',
    path: '/projects/{project}/reports/results.csv',
    tag: 'Reports',
    summary: 'Download every result in a period as CSV, up to 50,000 rows',
    perm: 'view',
    params: projectParams,
    query,
    async handle(c) {
      checkPeriod(c.query);
      const p = await findProject(c, c.params.project);
      const rows = await c.sql(
        `select x.created_at, r.number as run, r.name, r.environment, rc.number, rc.title, rc.suite, x.status, x.duration_ms, coalesce(${person('x.created_by')}->>'name', x.via, 'API') as by, ${commentOf('x')} as comment
        from ${scope.replace(' where', ' join run_cases rc on rc.id = x.run_case_id where')} order by x.created_at limit 50000`,
        values(p.id, c.query),
      );
      const body = csv(
        [
          'Time',
          'Run',
          'Run name',
          'Environment',
          'Case',
          'Title',
          'Suite',
          'Result',
          'Duration (ms)',
          'By',
          'Comment',
        ],
        rows.map((r) => [
          r.created_at,
          r.run,
          r.name,
          r.environment,
          `${p.key}-${r.number}`,
          r.title,
          r.suite,
          r.status,
          r.duration_ms,
          r.by,
          r.comment,
        ]),
      );
      // The mark at the start makes Excel read it as UTF-8.
      return new Response(`\uFEFF${body}`, {
        headers: {
          'content-type': 'text/csv; charset=utf-8',
          'content-disposition': `attachment; filename="${p.key.toLowerCase()}-results-${c.query.from}-${c.query.to}.csv"`,
          'x-content-type-options': 'nosniff',
        },
      });
    },
  }),
];
