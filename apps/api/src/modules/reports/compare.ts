import { z } from 'zod';
import { endpoint, findProject, numberParams } from '../../kernel.ts';
import { findRun } from '../runs.ts';
import type { RunComparison } from '@qore/shared/reports';

export const compare = endpoint({
  method: 'get',
  path: '/projects/{project}/runs/{number}/compare',
  tag: 'Reports',
  summary: 'Compare a run with an earlier one',
  perm: 'view',
  params: numberParams,
  query: z.object({ with: z.coerce.number().int().positive() }),
  async handle(c): Promise<RunComparison> {
    const p = await findProject(c, c.params.project),
      after = await findRun(c, p.id, c.params.number),
      before = await findRun(c, p.id, c.query.with);
    const both = `from run_cases a join run_cases b on b.case_id = a.case_id and b.variant = a.variant and b.run_id = $2 where a.run_id = $1`;
    const cases = await c.sql(
      `select a.number, a.variant, a.title, a.suite, b.status as before, a.status as after ${both} and (a.status <> b.status or a.status = 'failed') order by a.position`,
      [after.id, before.id],
    );
    const [n] = await c.sql(
      `select (select count(*)::int ${both}) as shared, (select count(*)::int from run_cases where run_id = $1) as a, (select count(*)::int from run_cases where run_id = $2) as b`,
      [after.id, before.id],
    );
    return { before, after, cases, onlyBefore: n.b - n.shared, onlyAfter: n.a - n.shared } as any;
  },
});
