import { invalid, type Ctx } from '../../kernel.ts';
import { PLACEHOLDER, fill, type Parameters } from '@qore/shared/library';
import type { Step } from '@qore/shared/types';

const GONE = 'A shared step that no longer exists';
const LEFT_OUT: Step = { action: 'Too long to show here. Open the shared step to read it.', expected: '' };
type Found = Map<string, { title: string; steps: Step[]; deleted: boolean; project: string }>;

async function load(c: Ctx, lists: Step[][]): Promise<Found> {
  const ids = [...new Set(lists.flat().flatMap((s) => (s.shared ? [s.shared] : [])))];
  if (!ids.length) return new Map();
  const rows = await c.sql(
    `select id, title, steps, deleted_at, project_id from shared_steps where id = any($1::uuid[])`,
    [ids],
  );
  return new Map(
    rows.map((r) => [r.id, { title: r.title, steps: r.steps, deleted: !!r.deleted_at, project: r.project_id }]),
  );
}
const MB = 1024 * 1024;
const lengthOf = (steps: Step[]) => steps.reduce((n, s) => n + s.action.length + s.expected.length, 0);
/**
 * Adds the title and content of shared steps, for reading. Two hundred references to one long shared step take a few
 * kilobytes to store and hundreds of megabytes to send, so what does not fit in `room` is left out, or refused.
 */
export async function readSteps(
  c: Ctx,
  lists: Step[][],
  { room = 5 * MB, refuse }: { room?: number; refuse?: string } = {},
): Promise<Step[][]> {
  const found = await load(c, lists),
    size = new Map([...found].map(([id, x]) => [id, lengthOf(x.steps)]));
  return lists.map((l) =>
    l.map((s) => {
      if (!s.shared) return s;
      const x = found.get(s.shared),
        n = size.get(s.shared) ?? 0,
        fits = n <= room;
      if (fits) room -= n;
      else if (refuse) throw invalid(refuse);
      return { ...s, action: x?.title ?? GONE, steps: fits ? (x?.steps ?? []) : [LEFT_OUT] };
    }),
  );
}
/** Checks shared steps before saving a case. One that has since been deleted becomes ordinary steps again. */
export async function writeSteps(c: Ctx, projectId: string, steps: Step[]): Promise<Step[]> {
  const found = await load(c, [steps]);
  return steps.flatMap((s) => {
    if (!s.shared) return [s];
    const x = found.get(s.shared);
    if (!x || x.project !== projectId) throw invalid('That shared step is not in this project.');
    return x.deleted ? x.steps : [s];
  });
}
/** How long some text is, and how often it uses each parameter, so its filled size is known without filling it. */
interface Measured {
  length: number;
  uses: Map<string, { times: number; length: number }>;
}
function measure(texts: string[]): Measured {
  const uses: Measured['uses'] = new Map();
  let length = 0;
  for (const t of texts) {
    length += t.length;
    for (const [all, name] of t.matchAll(PLACEHOLDER)) {
      const k = name.trim().toLowerCase(),
        u = uses.get(k) ?? { times: 0, length: 0 };
      uses.set(k, { times: u.times + 1, length: u.length + all.length });
    }
  }
  return { length, uses };
}
const textsOf = (steps: Step[]) => steps.flatMap((s) => [s.action, s.expected]);
const MAX_ENTRIES = 20_000;

/**
 * Finishes cases that were just copied into a run: shared steps become their content, and a case with parameters
 * becomes one entry for each set of values. A new copy is recognised by the raw "parameters" in its snapshot.
 */
export async function expandRunCases(c: Ctx, runId: string) {
  const rows = (await c.sql(
    `select id, title, snapshot from run_cases where run_id = $1 and snapshot ? 'parameters'
      and (jsonb_array_length(snapshot->'parameters'->'rows') > 0 or jsonb_path_exists(snapshot, '$.steps[*].shared'))`,
    [runId],
  )) as { id: string; title: string; snapshot: { parameters: Parameters; preconditions: string; steps: Step[] } }[];
  const found = await load(
    c,
    rows.map((r) => r.snapshot.steps),
  );

  // A small case can become a very large run, so the size is worked out before anything is built.
  const shared = new Map([...found].map(([id, x]) => [id, measure(textsOf(x.steps))]));
  let entries = 0,
    total = 0;
  for (const { title, snapshot } of rows) {
    const { names, rows: sets } = snapshot.parameters,
      own = snapshot.steps.filter((s) => !s.shared),
      parts = [
        measure([title, snapshot.preconditions, ...textsOf(own)]),
        ...snapshot.steps.flatMap((s) => (s.shared ? (shared.get(s.shared) ?? []) : [])),
      ];
    entries += sets.length || 1;
    if (entries > MAX_ENTRIES)
      throw invalid('With every set of values, this comes to more than 20,000 entries. Start a run with fewer cases.');
    const length = parts.reduce((n, p) => n + p.length, 0),
      used = names.map((name) => {
        const all = parts.flatMap((p) => p.uses.get(name.toLowerCase()) ?? []);
        return { times: all.reduce((n, u) => n + u.times, 0), length: all.reduce((n, u) => n + u.length, 0) };
      });
    for (const row of sets.length ? sets : [[]]) {
      const size = used.reduce((n, u, i) => n - u.length + u.times * (row[i] ?? '').length, length);
      total += size;
      if (size > MB) throw invalid(`"${title}" is over 1 MB with its shared steps and values. Make it shorter first.`);
      if (total > 50 * MB)
        throw invalid('With shared steps and values, this comes to more than 50 MB. Start a run with fewer cases.');
    }
  }

  let more = false;
  for (const r of rows) {
    const { parameters, ...rest } = r.snapshot,
      steps = r.snapshot.steps.flatMap((s) => (s.shared ? (found.get(s.shared)?.steps ?? []) : [s])),
      { names } = parameters;
    let made: { variant: number; title: string; snapshot: unknown }[] = [],
      size = 0;
    const save = async () => {
      if (made.length)
        await c.sql(
          `insert into run_cases (workspace_id, run_id, case_id, variant, position, number, title, suite, snapshot, assignee_id)
          select r.workspace_id, r.run_id, r.case_id, x.variant, r.position, r.number, x.title, r.suite, x.snapshot, r.assignee_id
          from run_cases r, jsonb_to_recordset($2::jsonb) as x(variant int, title text, snapshot jsonb) where r.id = $1`,
          [r.id, JSON.stringify(made)],
        );
      made = [];
      size = 0;
    };
    let first: { title: string; snapshot: string } | undefined;
    for (const [variant, row] of (parameters.rows.length ? parameters.rows : [[]]).entries()) {
      const put = (t: string) => fill(t, names, row);
      const title = names.length
        ? `${put(r.title)} (${names.map((n, k) => `${n}: ${row[k] || 'empty'}`).join(', ')})`
        : r.title;
      const snapshot = {
        ...rest,
        preconditions: put(rest.preconditions),
        steps: steps.map((s) => ({ action: put(s.action), expected: put(s.expected) })),
      };
      if (!variant) first = { title, snapshot: JSON.stringify(snapshot) };
      else {
        more = true;
        made.push({ variant, title, snapshot });
        size += lengthOf(snapshot.steps);
        if (size > 4 * MB) await save();
      }
    }
    await save();
    await c.sql(`update run_cases set title = $2, snapshot = $3 where id = $1`, [r.id, first!.title, first!.snapshot]);
  }
  await c.sql(`update run_cases set snapshot = snapshot - 'parameters' where run_id = $1 and snapshot ? 'parameters'`, [
    runId,
  ]);
  if (more)
    await c.sql(
      `update run_cases rc set position = x.n from (select id, row_number() over (order by position, variant) as n from run_cases where run_id = $1) x where rc.id = x.id`,
      [runId],
    );
}
