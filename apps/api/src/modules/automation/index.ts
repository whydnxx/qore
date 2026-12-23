import { endpoint, findProject, projectParams, type Module } from '../../kernel.ts';
import { adoptByName } from './ingest.ts';
import { followPipelines, pipelineEndpoints } from './pipelines.ts';
import type { AutomationOverview } from '@qore/shared/automation';
import { caseTestEndpoints, flaky } from './case-tests.ts';
import { resultEndpoints } from './results.ts';
import { unmatchedEndpoints } from './unmatched.ts';

export default {
  name: 'automation',
  tick: followPipelines,
  // Someone may type the test's name into a case instead of using the review page.
  async onEvent(c, e) {
    if (!e.projectId || !(e.event === 'case.created' || e.event === 'case.updated') || !e.data?.number) return;
    const [k] = await c.sql(
      `select id, automation_id from cases where project_id = $1 and number = $2 and deleted_at is null and automation_id is not null`,
      [e.projectId, e.data.number],
    );
    if (!k) return;
    // The name on a case wins over the same name linked as an extra test, so drop the extra one.
    await c.sql(`delete from case_tests where project_id = $1 and name = $2`, [e.projectId, k.automation_id]);
    await adoptByName(c, { id: e.projectId }, new Map([[k.automation_id, k.id]]));
  },
  endpoints: [
    endpoint({
      method: 'get',
      path: '/projects/{project}/automation',
      tag: 'Automation',
      summary: 'Get automation coverage, flaky tests and tests that stopped reporting',
      perm: 'view',
      params: projectParams,
      async handle(c): Promise<AutomationOverview> {
        const p = await findProject(c, c.params.project);
        const [n] = await c.sql(
          `select count(*)::int as cases, count(*) filter (where method = 'automated')::int as automated,
          count(*) filter (where method = 'automated' and (automation_id is not null or exists (select 1 from case_tests t where t.case_id = k.id) or exists (select 1 from results x where x.case_id = k.id and x.test is not null)))::int as linked,
          (select count(*)::int from unmatched_tests where project_id = $1 and ignored_at is null) as unmatched
          from cases k where project_id = $1 and deleted_at is null`,
          [p.id],
        );
        const suites = await c.sql(
          `with recursive tree as (select id, name, id as top, position from suites where project_id = $1 and parent_id is null union all select s.id, t.name, t.top, t.position from suites s join tree t on s.parent_id = t.id)
          select coalesce(t.name, 'No suite') as name, count(*)::int as cases, count(*) filter (where k.method = 'automated')::int as automated
          from cases k left join tree t on t.id = k.suite_id where k.project_id = $1 and k.deleted_at is null group by t.top, t.name, t.position order by t.position nulls last, t.name`,
          [p.id],
        );
        const silent = await c.sql(
          `select k.number, k.title, x.at as "lastAt", count(*) over ()::int as n from cases k left join lateral (select max(created_at) as at from results where case_id = k.id and test is not null) x on true
          where k.project_id = $1 and k.deleted_at is null and k.method = 'automated' and (x.at is null or x.at < now() - interval '30 days') order by x.at nulls first, k.number limit 10`,
          [p.id],
        );
        const slow = await c.sql(
          `select number, title, max(duration_ms)::int as "durationMs" from (select distinct on (x.case_id, x.test) k.number, k.title, x.duration_ms from results x join cases k on k.id = x.case_id
          where k.project_id = $1 and k.deleted_at is null and x.test is not null and x.duration_ms is not null and x.created_at > now() - interval '30 days' order by x.case_id, x.test, x.created_at desc) y
          group by number, title order by 3 desc limit 5`,
          [p.id],
        );
        return {
          ...(n as any),
          suites,
          flaky: await flaky(c, p.id),
          silent: silent.map(({ n: _, ...s }) => s),
          silentCount: silent[0]?.n ?? 0,
          slow,
        };
      },
    }),
    ...resultEndpoints,
    ...unmatchedEndpoints,
    ...caseTestEndpoints,
    ...pipelineEndpoints,
  ],
} satisfies Module;
