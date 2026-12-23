import { z } from 'zod';
import { commentOf, endpoint, findProject, notFound, numberParams, writableProject, type Ctx } from '../../kernel.ts';
import { adoptByName } from './ingest.ts';
import { findCase, updateCase } from '../cases.ts';
import type { CaseAutomation, FlakyTest } from '@qore/shared/automation';
import { addTest, checkFree, linked } from './case-links.ts';

const caseParams = numberParams;
// A case with parameters gets the same result once per set of values. Counting the first set counts each result once.
const resultCols = `x.test, x.status, x.flaky, x.duration_ms as "durationMs", ${commentOf('x')} as message, (select number from runs where id = x.run_id) as "runNumber", x.created_at as at`;
/**
 * A test is flaky when it passed on a retry, or changed between passing and failing three times in its last 20 results.
 * One break and one repair is two changes, which is what a real bug looks like.
 */
export const flaky = (c: Ctx, projectId: string, caseId: string | null = null) =>
  c.sql<FlakyTest>(
    `with recent as (
      select x.case_id, x.test, x.status, x.flaky, x.created_at, row_number() over (partition by x.case_id, x.test order by x.created_at desc) as n
      from results x join cases k on k.id = x.case_id join run_cases rc on rc.id = x.run_case_id and rc.variant = 0
      where k.project_id = $1 and k.deleted_at is null and ($2::uuid is null or k.id = $2) and x.test is not null and x.status in ('passed','failed') and x.created_at > now() - interval '90 days'),
    steps as (select *, lag(status) over (partition by case_id, test order by created_at) as before from recent where n <= 20),
    seen as (select case_id, test, string_agg(left(status, 1), '' order by created_at) as strip, count(*) filter (where flaky)::int as retried, count(*) filter (where before <> status)::int as flips, count(*)::int as runs from steps group by case_id, test)
    select k.number, k.title, s.test, s.strip, s.retried, s.flips, s.runs from seen s join cases k on k.id = s.case_id
    where s.retried > 0 or s.flips >= 3 order by s.retried + s.flips desc, k.number limit 50`,
    [projectId, caseId],
  );

/** The automated tests of one case. */
export const caseTestEndpoints = [
  endpoint({
    method: 'get',
    path: '/projects/{project}/cases/{number}/automation',
    tag: 'Automation',
    summary: 'Get the automated tests linked to a case, and their latest results',
    perm: 'view',
    params: caseParams,
    query: z.object({ run: z.coerce.number().int().optional().describe('Only results from this run') }),
    async handle(c): Promise<CaseAutomation> {
      const p = await findProject(c, c.params.project);
      // A run keeps showing a case that was deleted since.
      const [k] = await c.sql(`select id, automation_id from cases where project_id = $1 and number = $2`, [
        p.id,
        c.params.number,
      ]);
      if (!k) throw notFound('That test case');
      return {
        automationId: k.automation_id,
        tests: (await c.sql(`select id, name from case_tests where case_id = $1 order by name`, [k.id])) as any,
        recent: (await c.sql(
          c.query.run
            ? `select * from (select distinct on (x.test) ${resultCols} from results x join runs r on r.id = x.run_id join run_cases rc on rc.id = x.run_case_id and rc.variant = 0 where x.case_id = $1 and r.number = $2 and r.project_id = $3 and x.test is not null order by x.test, x.created_at desc) y order by test`
            : `select ${resultCols} from results x join run_cases rc on rc.id = x.run_case_id and rc.variant = 0 where x.case_id = $1 and x.test is not null order by x.created_at desc limit 10`,
          c.query.run ? [k.id, c.query.run, p.id] : [k.id],
        )) as any,
        flaky: await flaky(c, p.id, k.id),
      };
    },
  }),
  endpoint({
    method: 'post',
    path: '/projects/{project}/cases/{number}/automation/tests',
    tag: 'Automation',
    summary: 'Link another automated test to a case, by name',
    perm: 'cases:write',
    params: caseParams,
    body: z.object({ name: z.string().trim().min(1, 'Enter the name of the test.').max(500) }),
    async handle(c) {
      const p = await writableProject(c, c.params.project),
        k = await findCase(c, p.id, c.params.number),
        { name } = c.body;
      await checkFree(c, p, k.id, name);
      if (!k.automationId) await updateCase(c, p, k.number, { automationId: name, method: 'automated' });
      else {
        await addTest(c, p, k.id, name);
        await adoptByName(c, p, new Map([[name, k.id]]));
        if (k.method !== 'automated') await updateCase(c, p, k.number, { method: 'automated' });
      }
      await linked(c, p, k as any, 'linked an automated test to');
    },
  }),
  endpoint({
    method: 'delete',
    path: '/projects/{project}/cases/{number}/automation/tests/{id}',
    tag: 'Automation',
    summary: 'Unlink an automated test from a case. Use "main" for the one saved on the case itself',
    perm: 'cases:write',
    params: caseParams.extend({ id: z.union([z.literal('main'), z.uuid()]) }),
    async handle(c) {
      const p = await writableProject(c, c.params.project),
        k = await findCase(c, p.id, c.params.number);
      const [next] = await c.sql(
        c.params.id === 'main'
          ? `delete from case_tests where id = (select id from case_tests where case_id = $1 order by name limit 1) returning name`
          : `delete from case_tests where case_id = $1 and id = $2 returning name`,
        c.params.id === 'main' ? [k.id] : [k.id, c.params.id],
      );
      if (c.params.id === 'main') await updateCase(c, p, k.number, { automationId: next?.name ?? null });
      else if (!next) throw notFound('That test');
      await linked(c, p, k as any, 'unlinked an automated test from');
    },
  }),
];
