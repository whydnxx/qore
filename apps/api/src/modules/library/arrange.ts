import { z } from 'zod';
import { MAX_SUITE_DEPTH } from '@qore/shared/library';
import { endpoint, invalid, notFound, projectParams, writableProject, type Ctx } from '../../kernel.ts';
import { tooDeep } from './parse/draft.ts';
import { checkSize, checkSuite, insertCases, updateCase, SUITE_TREE, CASE_ORDER } from '../cases.ts';

const inProject = projectParams.extend({ id: z.uuid() });
const numbers = z
  .array(z.number().int())
  .min(1)
  .max(500)
  .transform((n) => [...new Set(n)]);
const some = (n: number, what: string) => `${n} ${what}${n === 1 ? '' : 's'}`;

/** Holds the project's row, so two people arranging at once take turns. */
const lockProject = (c: Ctx, id: string) => c.sql(`select 1 from projects where id = $1 for update`, [id]);
const place = <T>(list: T[], moving: T[], before: T | undefined, after: T | undefined) => {
  const rest = list.filter((x) => !moving.includes(x)),
    at = before !== undefined ? rest.indexOf(before) : after !== undefined ? rest.indexOf(after) + 1 : rest.length;
  return rest.toSpliced(at, 0, ...moving);
};
const setPositions = (c: Ctx, table: 'cases' | 'suites', ids: string[]) =>
  c.sql(
    `update ${table} t set position = x.n from unnest($1::uuid[]) with ordinality as x(id, n) where t.id = x.id and t.position <> x.n`,
    [ids],
  );

/** Moving and copying cases, and ordering suites. */
export const arrange = [
  endpoint({
    method: 'post',
    path: '/projects/{project}/cases/arrange',
    tag: 'Test cases',
    summary: 'Move test cases next to another one, or to the end of a suite',
    perm: 'cases:write',
    params: projectParams,
    body: z.object({
      numbers,
      before: z.number().int().optional().describe('Put them before this case, in its suite'),
      after: z.number().int().optional().describe('Put them after this case, in its suite'),
      suiteId: z.uuid().nullish().describe('Used without before and after. null is "No suite"'),
    }),
    async handle(c) {
      const p = await writableProject(c, c.params.project),
        b = c.body,
        by = b.before ?? b.after;
      if (by === undefined && b.suiteId === undefined)
        throw invalid('Say where to put them: before, after or suiteId.');
      if (by !== undefined && b.numbers.includes(by)) throw invalid('A case cannot be placed next to itself.');
      await lockProject(c, p.id);
      await checkSuite(c, p.id, b.suiteId);
      const rows = await c.sql(
        `select id, number, suite_id from cases where project_id = $1 and deleted_at is null and number = any($2::int[])`,
        [p.id, [...b.numbers, ...(by === undefined ? [] : [by])]],
      );
      const find = (n: number) => rows.find((r) => r.number === n);
      const moving = b.numbers.map((n) => {
        const r = find(n);
        if (!r) throw notFound(`${p.key}-${n}`);
        return r;
      });
      const next = by === undefined ? null : find(by);
      if (by !== undefined && !next) throw notFound(`${p.key}-${by}`);
      const suiteId: string | null = next ? next.suite_id : (b.suiteId ?? null),
        from = moving.filter((m) => m.suite_id !== suiteId);
      if (from.length)
        await checkSize(
          c,
          p.id,
          from.map((m) => m.number),
        );
      for (const m of from) await updateCase(c, p, m.number, { suiteId }, { quiet: true });
      const order = (
        await c.sql(
          `select id from cases where project_id = $1 and deleted_at is null and suite_id is not distinct from $2::uuid order by position, number`,
          [p.id, suiteId],
        )
      ).map((r) => r.id);
      await setPositions(
        c,
        'cases',
        place(
          order,
          moving.map((m) => m.id),
          b.before === undefined ? undefined : next!.id,
          b.before === undefined ? next?.id : undefined,
        ),
      );
      await c.record({
        event: from.length ? 'case.moved' : 'case.reordered',
        summary: `${from.length ? 'moved' : 'reordered'} ${moving.length === 1 ? `${p.key}-${moving[0].number}` : some(moving.length, 'case')}`,
        type: 'case',
        ref: moving.length === 1 ? `${p.key}-${moving[0].number}` : null,
        projectId: p.id,
        projectKey: p.key,
        data: { numbers: b.numbers, suiteId },
      });
      return { moved: moving.length };
    },
  }),
  endpoint({
    method: 'post',
    path: '/projects/{project}/cases/copy',
    tag: 'Test cases',
    summary: 'Copy test cases, to the same suite or another. Results are not copied',
    perm: 'cases:write',
    params: projectParams,
    body: z.object({
      numbers,
      suiteId: z.uuid().nullish().describe('Leave out to copy each case beside the original'),
    }),
    async handle(c) {
      const p = await writableProject(c, c.params.project),
        { suiteId } = c.body;
      await checkSuite(c, p.id, suiteId);
      await checkSize(c, p.id, c.body.numbers);
      const rows = await c.sql(
        `${SUITE_TREE} select c.* from cases c left join tree s on s.id = c.suite_id where c.project_id = $1 and c.deleted_at is null and c.number = any($2::int[]) order by ${CASE_ORDER}`,
        [p.id, c.body.numbers],
      );
      if (rows.length !== c.body.numbers.length) throw notFound('One of those test cases');
      const made = await insertCases(
        c,
        p,
        rows.map((k) => {
          const to = suiteId === undefined ? k.suite_id : suiteId;
          return {
            title: to === k.suite_id ? `${k.title.slice(0, 293)} (copy)` : k.title,
            suiteId: to,
            description: k.description,
            preconditions: k.preconditions,
            steps: k.steps,
            parameters: k.parameters,
            priority: k.priority,
            severity: k.severity,
            type: k.type,
            // The automated test belongs to the original, so the copy starts as manual.
            method: 'manual' as const,
            tags: k.tags,
            custom: k.custom,
          };
        }),
      );
      await c.record({
        event: 'case.copied',
        summary: `copied ${rows.length === 1 ? `${p.key}-${rows[0].number}` : some(rows.length, 'case')}`,
        type: 'case',
        ref: made.length === 1 ? `${p.key}-${made[0].number}` : null,
        projectId: p.id,
        projectKey: p.key,
        data: { from: rows.map((r) => r.number), to: made.map((m) => m.number) },
      });
      return { numbers: made.map((m) => m.number) };
    },
  }),
  endpoint({
    method: 'post',
    path: '/projects/{project}/suites/{id}/arrange',
    tag: 'Suites',
    summary: 'Put a suite before or after another one, or last inside a parent',
    perm: 'cases:write',
    params: inProject,
    body: z.object({ before: z.uuid().optional(), after: z.uuid().optional(), parentId: z.uuid().nullish() }),
    async handle(c) {
      const p = await writableProject(c, c.params.project),
        b = c.body,
        by = b.before ?? b.after;
      await lockProject(c, p.id);
      const all = await c.sql(
          `select id, parent_id, name from suites where project_id = $1 order by position, created_at`,
          [p.id],
        ),
        get = (id: string) => {
          const s = all.find((x) => x.id === id);
          if (!s) throw notFound('That suite');
          return s;
        };
      const s = get(c.params.id),
        parent: string | null = by ? get(by).parent_id : (b.parentId ?? null);
      if (by === s.id) throw invalid('A suite cannot be placed next to itself.');
      let depth = 0;
      for (let up = parent; up; up = get(up).parent_id, depth++)
        if (up === s.id) throw invalid('A suite cannot be moved inside itself.');
      if (parent !== s.parent_id)
        for (let level = [s.id]; level.length; level = all.filter((x) => level.includes(x.parent_id)).map((x) => x.id))
          if (++depth > MAX_SUITE_DEPTH) throw tooDeep();
      await c.sql(`update suites set parent_id = $2, updated_at = now() where id = $1`, [s.id, parent]);
      const siblings = all.filter((x) => x.parent_id === parent || x.id === s.id).map((x) => x.id);
      await setPositions(c, 'suites', place(siblings, [s.id], b.before, b.before ? undefined : b.after));
      await c.record({
        event: 'suite.updated',
        summary: `moved the suite ${s.name}`,
        type: 'suite',
        ref: s.id,
        projectId: p.id,
        projectKey: p.key,
      });
    },
  }),
];
