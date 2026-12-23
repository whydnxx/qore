import { z } from 'zod';
import {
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
import { checkMove, workflow } from './workspace.ts';
import { fieldsFor, fieldValue, memberIds, mergeCustom } from './library/fields.ts';
import { readSteps, writeSteps } from './library/steps.ts';
import { NO_PARAMETERS } from '@qore/shared/library';
import { CASE_TYPES, METHODS, PRIORITIES, RESULT_STATUSES, SEVERITIES, type Step } from '@qore/shared/types';

const LAST = `coalesce((select rc.status from run_cases rc where rc.case_id = c.id and rc.status <> 'untested' order by rc.tested_at desc limit 1), 'untested')`;
export const caseCols = `c.id, c.number, c.suite_id as "suiteId", c.title, c.priority, c.severity, c.type, c.method, c.status, c.tags, c.automation_id as "automationId", ${LAST} as "lastResult", c.updated_at as "updatedAt"`;
const detailCols = `${caseCols}, c.description, c.preconditions, c.steps, c.parameters, c.version, c.custom, c.created_at as "createdAt", ${person('c.created_by')} as "createdBy", (select name from suites s where s.id = c.suite_id) as "suiteName",
  coalesce((select jsonb_agg(h order by h.at desc) from (select r.number as "runNumber", rc.status, rc.tested_at as at from run_cases rc join runs r on r.id = rc.run_id where rc.case_id = c.id and rc.status <> 'untested' order by rc.tested_at desc limit 12) h), '[]') as history`;

/** Drops empty rows and columns, and makes every row as wide as the names. */
const parametersIn = z
  .object({ names: z.array(text(60)).max(10), rows: z.array(z.array(text(1000))).max(100) })
  .transform((p, x) => {
    const keep = p.names.flatMap((n, i) => (n ? [i] : [])),
      names = keep.map((i) => p.names[i]);
    if (new Set(names.map((n) => n.toLowerCase())).size !== names.length)
      x.addIssue({ code: 'custom', message: 'Two parameters have the same name.' });
    if (names.some((n) => /[{}]/.test(n))) x.addIssue({ code: 'custom', message: 'Leave { and } out of the name.' });
    if (p.rows.some((r) => p.names.some((n, i) => !n && r[i])))
      x.addIssue({ code: 'custom', message: 'Name every parameter that has values.' });
    const rows = p.rows.map((r) => keep.map((i) => r[i] ?? '')).filter((r) => r.some(Boolean));
    return { names, rows };
  })
  .describe('Test data. A run gets one entry for each row, with {{name}} replaced by its value');

const fields = {
  title,
  description: text(20_000),
  preconditions: text(20_000),
  steps: z
    .array(
      z.object({
        action: text(5000).default(''),
        expected: text(5000).default(''),
        shared: z.uuid().optional().describe('The id of a shared step to use here, in place of action and expected'),
      }),
    )
    .max(200)
    .transform((s): Step[] =>
      s
        .filter((x) => x.action || x.expected || x.shared)
        .map((x) =>
          x.shared ? { action: '', shared: x.shared, expected: '' } : { action: x.action, expected: x.expected },
        ),
    ),
  parameters: parametersIn,
  priority: z.enum(PRIORITIES),
  severity: z.enum(SEVERITIES),
  type: z.enum(CASE_TYPES),
  method: z.enum(METHODS),
  status: z.string(),
  tags: z
    .array(z.string().trim().min(1).max(40))
    .max(30)
    .transform((t) => [...new Set(t)]),
  automationId: z
    .string()
    .trim()
    .max(500)
    .nullable()
    .transform((s) => s || null),
  suiteId: z.uuid().nullable(),
  custom: z
    .record(z.string(), z.unknown())
    .describe('Custom field values, by field id or name. Fields left out keep their value, and null clears one'),
};
const editable = z.object(fields).partial();
export const newCase = editable.extend({ title });
export type CaseInput = z.output<typeof editable>;

/** Suites with their full path, and a sort key that puts each one after its parent. Needs the project's id as $1. */
export const SUITE_TREE = `with recursive tree as (
  select id, name as path, array[lpad(position::text, 9, '0') || created_at::text] as ord from suites where parent_id is null and project_id = $1
  union all select s.id, t.path || ' / ' || s.name, t.ord || (lpad(s.position::text, 9, '0') || s.created_at::text) from suites s join tree t on s.parent_id = t.id)`;
/** Needs SUITE_TREE joined as s. */
export const CASE_ORDER = `s.ord nulls first, c.position, c.number`;
export const caseQuery = z.object({
  suite: z.string().optional().describe('A suite id (includes nested suites), or "none"'),
  q: z.string().max(200).optional(),
  priority: z.enum(PRIORITIES).optional(),
  severity: z.enum(SEVERITIES).optional(),
  type: z.enum(CASE_TYPES).optional(),
  method: z.enum(METHODS).optional(),
  status: z.string().max(40).optional(),
  tag: z.string().max(40).optional(),
  result: z
    .enum([...RESULT_STATUSES, 'untested'])
    .optional()
    .describe('Last result'),
  shared: z.uuid().optional().describe('Cases that use this shared step'),
  custom: z.string().max(5000).optional().describe('Values by custom field id, as JSON: {"<id>": "<value>"}'),
});
/** The SQL for a list of cases. Uses the alias c, and the project's id as $1. */
export async function caseFilter(c: Ctx, projectId: string, q: z.output<typeof caseQuery>) {
  const values: unknown[] = [projectId],
    w = ['c.project_id = $1', 'c.deleted_at is null'];
  const add = (cond: (n: string) => string, x: unknown) => {
    values.push(x);
    w.push(cond(`$${values.length}`));
  };
  if (q.suite === 'none') w.push('c.suite_id is null');
  else if (q.suite)
    add(
      (n) =>
        `c.suite_id in (with recursive d as (select id from suites where id = ${n}::uuid union select s.id from suites s join d on s.parent_id = d.id) select id from d)`,
      q.suite,
    );
  if (q.q) {
    const num = q.q.match(/^(?:([a-z][a-z0-9]*)-)?(\d{1,9})$/i);
    if (num) add((n) => `(c.number = ${n}::int or c.title ilike '%' || ${n}::text || '%')`, num[2]);
    else add((n) => `(c.title ilike '%' || ${n} || '%' or ${n} = any(c.tags))`, q.q.replace(/[\\%_]/g, '\\$&'));
  }
  for (const k of ['priority', 'severity', 'type', 'method', 'status'] as const)
    if (q[k]) add((n) => `c.${k} = ${n}`, q[k]);
  if (q.tag) add((n) => `${n} = any(c.tags)`, q.tag);
  if (q.result) add((n) => `${LAST} = ${n}`, q.result);
  if (q.shared) add((n) => `c.steps @> ${n}::jsonb`, JSON.stringify([{ shared: q.shared }]));
  if (q.custom) {
    let given: unknown;
    try {
      given = JSON.parse(q.custom);
    } catch {
      given = null;
    }
    if (!given || typeof given !== 'object' || Array.isArray(given)) throw invalid('"custom" must be a JSON object.');
    const fields = await fieldsFor(c, projectId);
    for (const [id, v] of Object.entries(given)) {
      const f = fields.find((x) => x.id === id);
      // A saved filter can outlive its field. Matching nothing says so better than quietly matching everything.
      if (!f) w.push('false');
      // An unticked box is not stored, so "no" means the value is missing.
      else if (v === false) add((n) => `not c.custom ? ${n}`, id);
      else add((n) => `c.custom @> ${n}::jsonb`, JSON.stringify({ [id]: f.type === 'choices' ? [v] : v }));
    }
  }
  return { where: w.join(' and '), values };
}
export async function checkSuite(c: Ctx, projectId: string, suiteId: string | null | undefined) {
  if (suiteId && !(await c.sql(`select 1 from suites where id = $1 and project_id = $2`, [suiteId, projectId])).length)
    throw invalid('That suite is not in this project.');
}
async function checkAutomationId(c: Ctx, projectId: string, automationId: string | null | undefined, self?: string) {
  if (!automationId) return;
  const [x] = await c.sql(
    `select number from cases where project_id = $1 and automation_id = $2 and deleted_at is null and id is distinct from $3::uuid`,
    [projectId, automationId, self ?? null],
  );
  if (x) throw conflict(`Case ${x.number} already uses that automated test name.`);
}
/** Creates cases in one go. Import and CI use it too, so numbering and defaults stay in one place. */
export async function insertCases(
  c: Ctx,
  project: { id: string },
  list: CaseInput[],
): Promise<{ id: string; number: number }[]> {
  if (!list.length) return [];
  const start = (await workflow(c, 'case')).statuses[0].key;
  let number = await takeNumber(c, project.id, 'case', list.length);
  const out: { id: string; number: number }[] = [];
  for (const b of list) {
    const [r] = await c.sql(
      `insert into cases (workspace_id, project_id, suite_id, number, title, description, preconditions, steps, priority, severity, type, method, status, tags, automation_id, custom, position, created_by, parameters)
      values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$4,$17,$18) returning id, number`,
      [
        c.workspaceId,
        project.id,
        b.suiteId ?? null,
        number++,
        b.title,
        b.description ?? '',
        b.preconditions ?? '',
        JSON.stringify(b.steps ?? []),
        b.priority ?? 'medium',
        b.severity ?? 'major',
        b.type ?? 'functional',
        b.method ?? (b.automationId ? 'automated' : 'manual'),
        b.status ?? start,
        b.tags ?? [],
        b.automationId ?? null,
        JSON.stringify(b.custom ?? {}),
        c.actor.userId,
        JSON.stringify(b.parameters ?? NO_PARAMETERS),
      ],
    );
    out.push(r as any);
  }
  return out;
}
/** Changing or copying a case reads all of it, and a case can hold two megabytes. */
export async function checkSize(c: Ctx, projectId: string, numbers: number[]) {
  const [{ n }] = await c.sql(
    `select coalesce(sum(length(description) + length(preconditions) + length(steps::text) + length(custom::text) + length(parameters::text)), 0)::bigint as n
    from cases where project_id = $1 and deleted_at is null and number = any($2::int[])`,
    [projectId, numbers],
  );
  if (Number(n) > 20 * 1024 * 1024) throw invalid('Those cases hold more than 20 MB of text. Choose fewer at a time.');
}
export async function findCase(c: Ctx, projectId: string, number: number) {
  const [r] = await c.sql(
    `select ${detailCols} from cases c where c.project_id = $1 and c.number = $2 and c.deleted_at is null`,
    [projectId, number],
  );
  if (!r) throw notFound('That test case');
  [r.steps] = await readSteps(c, [r.steps]);
  return r;
}
/** Equal as stored: Postgres keeps an object's keys in its own order. */
const sorted = (v: unknown): unknown =>
  Array.isArray(v)
    ? v.map(sorted)
    : v && typeof v === 'object'
      ? Object.fromEntries(
          Object.entries(v)
            .sort(([a], [b]) => (a < b ? -1 : 1))
            .map(([k, x]) => [k, sorted(x)]),
        )
      : v;
const equal = (a: unknown, b: unknown) => JSON.stringify(sorted(a)) === JSON.stringify(sorted(b));
const column: Record<string, string> = { suiteId: 'suite_id', automationId: 'automation_id' };
/** An earlier version's values, without fields, options or people that have gone since. */
async function earlierCustom(c: Ctx, projectId: string, then: Record<string, unknown>) {
  const people = await memberIds(c),
    out: Record<string, unknown> = {};
  for (const f of await fieldsFor(c, projectId)) {
    const r = fieldValue(f, then[f.id], people);
    out[f.id] = 'value' in r ? r.value : null;
  }
  return out;
}
const JSON_COLUMNS = ['steps', 'custom', 'parameters'];
const label: Record<string, string> = {
  suiteId: 'suite',
  automationId: 'automated test name',
  preconditions: 'preconditions',
  custom: 'custom fields',
};

export async function updateCase(
  c: Ctx,
  project: { id: string; key: string },
  number: number,
  body: CaseInput & { version?: number },
  /** quiet: one action changes many cases and is recorded once. lenient: required custom fields may stay empty. */
  { quiet = false, lenient = false } = {},
) {
  const [old] = await c.sql(
    `select * from cases where project_id = $1 and number = $2 and deleted_at is null for update`,
    [project.id, number],
  );
  if (!old) throw notFound('That test case');
  const { version, ...b } = body;
  if (version && version !== old.version)
    throw conflict(
      'Someone else saved this case while you were editing. Reload it to see their changes, then make yours.',
    );
  if (b.status !== undefined) await checkMove(c, 'case', old.status, b.status);
  await checkSuite(c, project.id, b.suiteId);
  await checkAutomationId(c, project.id, b.automationId, old.id);
  if (b.steps) b.steps = await writeSteps(c, project.id, b.steps);
  if (b.custom) b.custom = await mergeCustom(c, project.id, b.custom, old.custom, lenient);
  const changed = (Object.keys(b) as (keyof CaseInput)[]).filter(
    (k) => b[k] !== undefined && !equal(b[k], old[column[k] ?? k]),
  );
  if (changed.length) {
    const { id, workspace_id, project_id, ...snapshot } = old;
    await c.sql(
      `insert into case_versions (workspace_id, case_id, version, changed, snapshot, changed_by) values ($1,$2,$3,$4,$5,$6)`,
      [c.workspaceId, old.id, old.version, changed.map((k) => label[k] ?? k), JSON.stringify(snapshot), c.actor.userId],
    );
    const u = patch(
      Object.fromEntries(changed.map((k) => [column[k] ?? k, JSON_COLUMNS.includes(k) ? JSON.stringify(b[k]) : b[k]])),
    );
    await c.sql(`update cases set version = version + 1, ${u.set} where id = $1`, [old.id, ...u.values]);
    if (quiet) return;
    await c.record({
      event: 'case.updated',
      summary: `edited ${project.key}-${number} ${b.title ?? old.title}`,
      type: 'case',
      ref: `${project.key}-${number}`,
      projectId: project.id,
      projectKey: project.key,
      data: { number, title: b.title ?? old.title, changed },
    });
  }
}

export default {
  name: 'cases',
  endpoints: [
    endpoint({
      method: 'get',
      path: '/projects/{project}/cases',
      tag: 'Test cases',
      summary: 'List test cases',
      perm: 'view',
      params: projectParams,
      query: caseQuery.extend({
        limit: z.coerce.number().int().min(1).max(500).default(100),
        offset: z.coerce.number().int().min(0).default(0),
      }),
      async handle(c) {
        const p = await findProject(c, c.params.project),
          { where, values } = await caseFilter(c, p.id, c.query),
          [{ n: total }] = await c.sql(`select count(*)::int as n from cases c where ${where}`, values);
        const items = await c.sql(
          `${SUITE_TREE} select ${caseCols} from cases c left join tree s on s.id = c.suite_id where ${where} order by ${CASE_ORDER} limit $${values.length + 1} offset $${values.length + 2}`,
          [...values, c.query.limit, c.query.offset],
        );
        return { total, items };
      },
    }),
    endpoint({
      method: 'post',
      path: '/projects/{project}/cases',
      tag: 'Test cases',
      summary: 'Create a test case',
      perm: 'cases:write',
      params: projectParams,
      body: newCase,
      async handle(c) {
        const p = await writableProject(c, c.params.project);
        await checkSuite(c, p.id, c.body.suiteId);
        await checkAutomationId(c, p.id, c.body.automationId);
        if (c.body.status) await checkMove(c, 'case', null, c.body.status);
        const [r] = await insertCases(c, p, [
          {
            ...c.body,
            steps: await writeSteps(c, p.id, c.body.steps ?? []),
            custom: await mergeCustom(c, p.id, c.body.custom ?? {}),
          },
        ]);
        await c.record({
          event: 'case.created',
          summary: `added ${p.key}-${r.number} ${c.body.title}`,
          type: 'case',
          ref: `${p.key}-${r.number}`,
          projectId: p.id,
          projectKey: p.key,
          data: { number: r.number, title: c.body.title },
        });
        return findCase(c, p.id, r.number);
      },
    }),
    endpoint({
      method: 'post',
      path: '/projects/{project}/cases/bulk',
      tag: 'Test cases',
      summary: 'Change or delete many test cases',
      perm: 'cases:write',
      params: projectParams,
      body: z.object({
        numbers: z.array(z.number().int()).min(1).max(500),
        set: editable
          .pick({ suiteId: true, priority: true, severity: true, method: true, type: true, status: true })
          .optional(),
        addTags: fields.tags.optional(),
      }),
      async handle(c) {
        const p = await writableProject(c, c.params.project);
        await checkSize(c, p.id, c.body.numbers);
        for (const n of c.body.numbers) {
          const b: CaseInput = { ...c.body.set };
          if (c.body.addTags?.length) {
            const [r] = await c.sql(`select tags from cases where project_id = $1 and number = $2`, [p.id, n]);
            b.tags = [...new Set([...(r?.tags ?? []), ...c.body.addTags])];
          }
          await updateCase(c, p, n, b);
        }
        return { changed: c.body.numbers.length };
      },
    }),
    endpoint({
      method: 'get',
      path: '/projects/{project}/cases/{number}',
      tag: 'Test cases',
      summary: 'Get a test case',
      perm: 'view',
      params: numberParams,
      async handle(c) {
        return findCase(c, (await findProject(c, c.params.project)).id, c.params.number);
      },
    }),
    endpoint({
      method: 'patch',
      path: '/projects/{project}/cases/{number}',
      tag: 'Test cases',
      summary: 'Edit a test case',
      perm: 'cases:write',
      params: numberParams,
      body: editable.extend({
        version: z
          .number()
          .int()
          .optional()
          .describe('The version you read. The edit is refused if someone saved since'),
      }),
      async handle(c) {
        const p = await writableProject(c, c.params.project);
        await updateCase(c, p, c.params.number, c.body);
        return findCase(c, p.id, c.params.number);
      },
    }),
    endpoint({
      method: 'delete',
      path: '/projects/{project}/cases/{number}',
      tag: 'Test cases',
      summary: 'Delete a test case. Past results are kept',
      perm: 'delete',
      params: numberParams,
      async handle(c) {
        const p = await writableProject(c, c.params.project);
        const [r] = await c.sql(
          `update cases set deleted_at = now() where project_id = $1 and number = $2 and deleted_at is null returning id, title`,
          [p.id, c.params.number],
        );
        if (!r) throw notFound('That test case');
        await c.sql(`delete from plan_cases where case_id = $1`, [r.id]);
        await c.record({
          event: 'case.deleted',
          summary: `deleted ${p.key}-${c.params.number} ${r.title}`,
          type: 'case',
          projectId: p.id,
          projectKey: p.key,
        });
      },
    }),
    endpoint({
      method: 'post',
      path: '/projects/{project}/cases/{number}/undelete',
      tag: 'Test cases',
      summary: 'Bring back a deleted test case',
      perm: 'delete',
      params: numberParams,
      async handle(c) {
        const p = await writableProject(c, c.params.project);
        const [r] = await c.sql(
          `select id, title, automation_id from cases where project_id = $1 and number = $2 and deleted_at is not null`,
          [p.id, c.params.number],
        );
        if (!r) throw notFound('That deleted test case');
        await checkAutomationId(c, p.id, r.automation_id, r.id);
        await c.sql(`update cases set deleted_at = null where id = $1`, [r.id]);
        await c.record({
          event: 'case.restored',
          summary: `restored ${p.key}-${c.params.number} ${r.title}`,
          type: 'case',
          ref: `${p.key}-${c.params.number}`,
          projectId: p.id,
          projectKey: p.key,
        });
        return findCase(c, p.id, c.params.number);
      },
    }),
    endpoint({
      method: 'get',
      path: '/projects/{project}/cases/{number}/versions',
      tag: 'Test cases',
      summary: 'List earlier versions, without what the case said then',
      perm: 'view',
      params: numberParams,
      async handle(c) {
        const k = await findCase(c, (await findProject(c, c.params.project)).id, c.params.number);
        return c.sql(
          `select version, changed, created_at as at, ${person('changed_by')} as by from case_versions where case_id = $1 order by version desc limit 100`,
          [k.id],
        );
      },
    }),
    endpoint({
      method: 'get',
      path: '/projects/{project}/cases/{number}/versions/{version}',
      tag: 'Test cases',
      summary: 'Get an earlier version, with what the case said then',
      perm: 'view',
      params: numberParams.extend({ version: z.coerce.number().int() }),
      async handle(c) {
        const k = await findCase(c, (await findProject(c, c.params.project)).id, c.params.number);
        const [v] = await c.sql(
          `select version, changed, snapshot, created_at as at, ${person('changed_by')} as by from case_versions where case_id = $1 and version = $2`,
          [k.id, c.params.version],
        );
        if (!v) throw notFound('That version');
        [v.snapshot.steps] = await readSteps(c, [v.snapshot.steps]);
        return v;
      },
    }),
    endpoint({
      method: 'post',
      path: '/projects/{project}/cases/{number}/versions/{version}/restore',
      tag: 'Test cases',
      summary: 'Put back an earlier version',
      perm: 'cases:write',
      params: numberParams.extend({ version: z.coerce.number().int() }),
      async handle(c) {
        const p = await writableProject(c, c.params.project),
          k = await findCase(c, p.id, c.params.number);
        const [v] = await c.sql(`select snapshot from case_versions where case_id = $1 and version = $2`, [
          k.id,
          c.params.version,
        ]);
        if (!v) throw notFound('That version');
        const s = v.snapshot;
        // Status and suite describe where the case is now, not what it says, so they stay.
        const body = {
          title: s.title,
          description: s.description,
          preconditions: s.preconditions,
          steps: s.steps,
          priority: s.priority,
          severity: s.severity,
          type: s.type,
          method: s.method,
          tags: s.tags,
          parameters: s.parameters ?? NO_PARAMETERS,
          custom: await earlierCustom(c, p.id, s.custom),
        };
        await updateCase(c, p, c.params.number, body, { lenient: true });
        return findCase(c, p.id, c.params.number);
      },
    }),
  ],
} satisfies Module;
