import { endpoint, findProject, projectParams } from '../../kernel.ts';
import { runCols } from '../runs.ts';
import type { Counts, Overview } from '@qore/shared/types';

export const overview = endpoint({
  method: 'get',
  path: '/projects/{project}/overview',
  tag: 'Reports',
  summary: 'Get the live report for a project',
  perm: 'view',
  params: projectParams,
  async handle(c): Promise<Overview> {
    const p = await findProject(c, c.params.project);
    // The run people are working on matters most; fall back to the last one finished.
    const [latest] = await c.sql(
      `select ${runCols} from runs r where r.project_id = $1 order by (r.status = 'open' and r.source = 'manual') desc, r.number desc limit 1`,
      [p.id],
    );
    const [n] = await c.sql(
      `select count(*)::int as "caseCount", count(*) filter (where method = 'automated')::int as automated,
          (select count(*)::int from defects d, workflows w where d.project_id = $1 and w.entity = 'defect' and not (w.definition->'statuses') @> jsonb_build_array(jsonb_build_object('key', d.status, 'category', 'done'))) as "openDefects"
          from cases where project_id = $1 and deleted_at is null`,
      [p.id],
    );
    const suites: { name: string; counts: Counts }[] = [];
    if (latest)
      for (const r of await c.sql(
        `select split_part(suite, ' / ', 1) as name, status, count(*)::int as n, min(position) as o from run_cases where run_id = $1 group by 1, 2 order by min(min(position)) over (partition by split_part(suite, ' / ', 1))`,
        [latest.id],
      )) {
        let s = suites.find((x) => x.name === (r.name || 'No suite'));
        if (!s)
          suites.push(
            (s = {
              name: r.name || 'No suite',
              counts: { passed: 0, failed: 0, blocked: 0, skipped: 0, untested: 0, total: 0 },
            }),
          );
        s.counts[r.status as keyof Counts] += r.n;
        s.counts.total += r.n;
      }
    const trend = (
      await c.sql(
        `select r.number, r.name, count(*) filter (where rc.status = 'passed')::int as passed, count(*) filter (where rc.status <> 'untested')::int as finished from runs r join run_cases rc on rc.run_id = r.id where r.project_id = $1 group by r.number, r.name having count(*) filter (where rc.status <> 'untested') > 0 order by r.number desc limit 12`,
        [p.id],
      )
    )
      .reverse()
      .map((r) => ({
        number: r.number,
        name: r.name,
        finished: r.finished,
        passRate: Math.round((r.passed / r.finished) * 100),
      }));
    const failing = (await c.sql(
      `select k.number, k.title, x.failures, x.runs, x.strip from (
            select case_id, count(*) filter (where status = 'failed')::int as failures, count(*)::int as runs, string_agg(left(status, 1), '' order by tested_at) as strip
            from (select rc.case_id, rc.status, rc.tested_at, row_number() over (partition by rc.case_id order by rc.tested_at desc) as i from run_cases rc join cases k on k.id = rc.case_id where k.project_id = $1 and k.deleted_at is null and rc.status <> 'untested') y where i <= 10 group by case_id) x
          join cases k on k.id = x.case_id where x.failures > 0 order by x.failures desc, x.runs, k.number limit 5`,
      [p.id],
    )) as Overview['failing'];
    return { latestRun: (latest as any) ?? null, ...(n as any), suites, trend, failing };
  },
});
