import type { z } from 'zod';
import type { Ctx } from '../../kernel.ts';
import { CASE_ORDER, SUITE_TREE, caseFilter, type caseQuery } from '../cases.ts';
import { workflow } from '../workspace.ts';
import { toCsv } from './csv.ts';
import { fieldsFor } from './fields.ts';
import { readSteps } from './steps.ts';
import { flatSteps } from '@qore/shared/library';

/** Cases as a file. Both formats can be imported again. */
export async function exportCases(
  c: Ctx,
  p: { id: string; key: string; name: string },
  format: 'csv' | 'json',
  q: z.output<typeof caseQuery>,
): Promise<Response> {
  const { where, values } = await caseFilter(c, p.id, q);
  const cases = await c.sql(
    `${SUITE_TREE} select c.*, s.path from cases c left join tree s on s.id = c.suite_id where ${where} order by ${CASE_ORDER}`,
    values,
  );
  const steps = await readSteps(
      c,
      cases.map((k) => k.steps),
      // An export with a step left out would lose it when it is imported again.
      {
        room: 50 * 1024 * 1024,
        refuse: 'The shared steps in these cases come to more than 50 MB. Export fewer cases at a time.',
      },
    ),
    fields = await fieldsFor(c, p.id),
    flow = await workflow(c, 'case'),
    names = new Map(
      (await c.sql(`select id, name from users where id in (select user_id from members)`)).map((u) => [
        u.id,
        u.name as string,
      ]),
    );
  const status = (k: string) => flow.statuses.find((s) => s.key === k)?.label ?? k;
  const shown = (f: (typeof fields)[number], v: any) => {
    const label = (id: string) => f.options.find((o) => o.id === id)?.label ?? '';
    return f.type === 'choice'
      ? label(v)
      : f.type === 'choices'
        ? v.map(label).filter(Boolean)
        : f.type === 'person'
          ? (names.get(v) ?? '')
          : v;
  };
  const file = (body: string, type: string) =>
    new Response(body, {
      headers: {
        'content-type': `${type}; charset=utf-8`,
        'content-disposition': `attachment; filename="${p.key}-cases.${format}"`,
        'x-content-type-options': 'nosniff',
        'cache-control': 'no-store',
      },
    });
  if (format === 'json') {
    const suites = await c.sql(
      `with recursive tree as (select id, array[name] as path, array[lpad(position::text, 9, '0') || created_at::text] as ord from suites where parent_id is null and project_id = $1
        union all select s.id, t.path || s.name, t.ord || (lpad(s.position::text, 9, '0') || s.created_at::text) from suites s join tree t on s.parent_id = t.id) select id, path from tree order by ord`,
      [p.id],
    );
    const paths = new Map(suites.map((s) => [s.id, s.path as string[]]));
    return file(
      JSON.stringify(
        {
          format: 'qore-cases',
          version: 1,
          project: { key: p.key, name: p.name },
          suites: q.suite ? undefined : suites.map((s) => s.path),
          customFields: fields.map((f) => ({
            name: f.name,
            type: f.type,
            required: f.required,
            options: f.options.map((o) => o.label),
          })),
          cases: cases.map((k, i) => ({
            id: `${p.key}-${k.number}`,
            suite: paths.get(k.suite_id) ?? [],
            title: k.title,
            description: k.description,
            preconditions: k.preconditions,
            steps: steps[i].map((s) =>
              s.shared ? { shared: s.action, steps: s.steps } : { action: s.action, expected: s.expected },
            ),
            parameters: k.parameters,
            priority: k.priority,
            severity: k.severity,
            type: k.type,
            method: k.method,
            status: status(k.status),
            tags: k.tags,
            automationId: k.automation_id,
            custom: Object.fromEntries(
              fields.filter((f) => k.custom[f.id] !== undefined).map((f) => [f.name, shown(f, k.custom[f.id])]),
            ),
          })),
        },
        null,
        2,
      ),
      'application/json',
    );
  }
  // One row for each step, with the rest of the case on the first.
  const rows = [
    [
      'ID',
      'Suite',
      'Title',
      'Description',
      'Preconditions',
      'Step',
      'Expected result',
      'Priority',
      'Severity',
      'Type',
      'Method',
      'Status',
      'Tags',
      'Automated test name',
      'Parameters',
      ...fields.map((f) => f.name),
    ],
  ];
  for (const [i, k] of cases.entries()) {
    const [first, ...more] = flatSteps(steps[i]);
    rows.push([
      `${p.key}-${k.number}`,
      k.path ?? '',
      k.title,
      k.description,
      k.preconditions,
      first?.action ?? '',
      first?.expected ?? '',
      k.priority,
      k.severity,
      k.type,
      k.method,
      status(k.status),
      k.tags.join(', '),
      k.automation_id ?? '',
      k.parameters.names.length ? JSON.stringify(k.parameters) : '',
      ...fields.map((f) => (k.custom[f.id] === undefined ? '' : [shown(f, k.custom[f.id])].flat().join(', '))),
    ]);
    const blank = rows[0].map(() => '');
    for (const s of more) rows.push(blank.with(5, s.action).with(6, s.expected));
  }
  return file(toCsv(rows), 'text/csv');
}
