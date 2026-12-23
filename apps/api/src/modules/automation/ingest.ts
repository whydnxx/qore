import { z } from 'zod';
import {
  ApiError,
  LIVE_CHANNEL,
  conflict,
  invalid,
  live,
  notFound,
  takeNumber,
  writableProject,
  type Ctx,
} from '../../kernel.ts';
import { READ_MS, readBody } from '../../body.ts';
import { insertCases } from '../cases.ts';
import { addCases, findRun, openRun } from '../runs.ts';
import { REPORT_FORMATS, type ImportSummary } from '@qore/shared/automation';
import type { ResultStatus } from '@qore/shared/types';
import { parseReport, testName, type ReportedTest } from './reports.ts';

type Project = { id: string; key: string };
const MAX_BYTES = 20 * 1024 * 1024,
  /** A result is saved for every case a test names and every set of values of that case, so few tests can become many. */
  MAX_RESULTS = 20_000;
export const IMPORTED_SUITE = 'Imported from CI';

interface AutomatedRow {
  runCaseId: string;
  caseId: string | null;
  test: string;
  status: ResultStatus;
  comment: string;
  durationMs: number | null;
  flaky: boolean;
  by: string | null;
  via: string | null;
  at?: string;
}
/**
 * Saves automated results, then works out what each case shows. A case can have several tests, arriving in any order and
 * from several machines: it takes the worst of the latest result of each. A result a person records afterwards wins.
 */
async function saveAutomated(c: Ctx, runId: string, rows: AutomatedRow[]) {
  if (!rows.length) return;
  const runCases = [...new Set(rows.map((r) => r.runCaseId))],
    messages = new Map<string, string>();
  for (const { comment } of rows) if (comment && !messages.has(comment)) messages.set(comment, crypto.randomUUID());
  await c.sql(
    `insert into result_messages (workspace_id, run_id, id, body) select $1, $2, x.id, x.body from jsonb_to_recordset($3::jsonb) as x(id uuid, body text)`,
    [c.workspaceId, runId, JSON.stringify([...messages].map(([body, id]) => ({ id, body })))],
  );
  await c.sql(
    `insert into results (workspace_id, run_id, run_case_id, case_id, status, message_id, duration_ms, created_by, via, created_at, test, flaky)
    select $1, $2, x."runCaseId", x."caseId", x.status, x."messageId", x."durationMs", x.by, x.via, coalesce(x.at, clock_timestamp()), x.test, x.flaky
    from jsonb_to_recordset($3::jsonb) as x("runCaseId" uuid, "caseId" uuid, status text, "messageId" uuid, "durationMs" int, by uuid, via text, at timestamptz, test text, flaky boolean)`,
    [
      c.workspaceId,
      runId,
      JSON.stringify(rows.map(({ comment, ...r }) => ({ ...r, messageId: messages.get(comment) }))),
    ],
  );
  await c.sql(
    `with manual as (select run_case_id, max(created_at) as at from results where run_case_id = any($1::uuid[]) and test is null group by run_case_id),
    latest as (
      select distinct on (r.run_case_id, r.test) r.run_case_id, r.status, r.message_id, r.comment, r.created_by, r.created_at from results r
      left join manual m on m.run_case_id = r.run_case_id
      where r.run_case_id = any($1::uuid[]) and r.test is not null and r.created_at > coalesce(m.at, '-infinity'::timestamptz)
      order by r.run_case_id, r.test, r.created_at desc),
    worst as (select distinct on (run_case_id) * from latest order by run_case_id, array_position(array['failed','blocked','passed','skipped'], status), created_at desc)
    update run_cases rc set status = w.status, comment = nullif(w.comment, ''), message_id = w.message_id, tested_by = w.created_by, tested_at = w.created_at from worst w where rc.id = w.run_case_id`,
    [runCases],
  );
}
/** A case with parameters is in a run once per set of values. A test covers the case, so its result goes to each of them. */
async function runCaseIds(c: Ctx, runId: string, caseIds: string[]) {
  await addCases(c, runId, caseIds);
  const rows = await c.sql(`select id, case_id from run_cases where run_id = $1 and case_id = any($2::uuid[])`, [
    runId,
    caseIds,
  ]);
  const ids = new Map<string, string[]>();
  for (const r of rows) ids.set(r.case_id, [...(ids.get(r.case_id) ?? []), r.id]);
  return ids;
}

/** Case numbers a test names, in its title, a tag or an annotation: "SHOP-12 pays by card". */
function numbersIn(key: string, t: ReportedTest) {
  const found = [t.title, ...(t.refs ?? [])].flatMap((s) => [
    ...s.matchAll(new RegExp(`\\b${key}-(\\d{1,9})\\b`, 'gi')),
  ]);
  return [...new Set(found.map((m) => Number(m[1])))];
}
/** A test is matched by the case IDs it names, and otherwise by the automated test name saved on a case. */
async function matcher(c: Ctx, p: Project, tests: ReportedTest[]) {
  const numbers = [...new Set(tests.flatMap((t) => numbersIn(p.key, t)))],
    names = [...new Set(tests.map(testName))];
  const byNumber = new Map(
    (
      await c.sql(
        `select id, number from cases where project_id = $1 and deleted_at is null and number = any($2::int[])`,
        [p.id, numbers],
      )
    ).map((k) => [k.number as number, k.id as string]),
  );
  // Direct names come last so they win over an extra test name that says the same.
  const byName = new Map<string, string>(
    (
      await c.sql(
        `select name, id from (select t.name, k.id, 0 as o from case_tests t join cases k on k.id = t.case_id where t.project_id = $1 and k.deleted_at is null and t.name = any($2::text[])
        union all select automation_id, id, 1 from cases where project_id = $1 and deleted_at is null and automation_id = any($2::text[])) x order by o`,
        [p.id, names],
      )
    ).map((r) => [r.name, r.id]),
  );
  const match = (t: ReportedTest): string[] => {
    const numbers = numbersIn(p.key, t);
    if (numbers.length > 50) throw invalid('One test can name up to 50 cases.');
    const named = numbers.flatMap((n) => byNumber.get(n) ?? []);
    if (named.length) return named;
    const id = byName.get(testName(t));
    return id ? [id] : [];
  };
  return { match, byName };
}

export async function importedSuite(c: Ctx, p: Project): Promise<string> {
  const [s] = await c.sql(`select id from suites where project_id = $1 and name = $2 order by created_at limit 1`, [
    p.id,
    IMPORTED_SUITE,
  ]);
  if (s) return s.id;
  const [made] = await c.sql(
    `insert into suites (workspace_id, project_id, name, position) values ($1,$2,$3,999999) returning id`,
    [c.workspaceId, p.id, IMPORTED_SUITE],
  );
  return made.id;
}

export async function ingest(c: Ctx, p: Project, runId: string, all: ReportedTest[], createMissing: boolean) {
  // Shards send at the same moment. Taking turns stops two of them from creating the same case, or deadlocking.
  await c.sql(`select 1 from projects where id = $1 for update`, [p.id]);
  // The same test twice in one report is a retry the runner did not mark, or a repeat. Any failure wins, so a lucky pass can't hide it.
  const rank: ResultStatus[] = ['failed', 'blocked', 'passed', 'skipped'],
    tests = new Map<string, ReportedTest & { key: string }>();
  for (const t of all) {
    const key = t.variant ? `${testName(t)} [${t.variant}]` : testName(t),
      had = tests.get(key);
    if (!had || rank.indexOf(t.status) < rank.indexOf(had.status)) tests.set(key, { ...t, key });
  }
  const { match, byName } = await matcher(c, p, [...tests.values()]);
  let created = 0;
  if (createMissing) {
    const fresh = new Map([...tests.values()].filter((t) => !match(t).length).map((t) => [testName(t), t]));
    if (fresh.size) {
      const suiteId = await importedSuite(c, p),
        names = [...fresh.keys()];
      const made = await insertCases(
        c,
        p,
        names.map((n) => ({
          title: fresh.get(n)!.title.slice(0, 300),
          automationId: n,
          method: 'automated' as const,
          suiteId,
        })),
      );
      made.forEach((m, i) => byName.set(names[i], m.id));
      created = made.length;
      await adoptByName(c, p, new Map(made.map((m, i) => [names[i], m.id])));
    }
  }
  const matched = [...tests.values()].flatMap((t) => match(t).map((caseId) => ({ t, caseId }))),
    ids = await runCaseIds(c, runId, [...new Set(matched.map((m) => m.caseId))]);
  const count = matched.reduce((n, { caseId }) => n + (ids.get(caseId)?.length ?? 0), 0);
  if (count > MAX_RESULTS)
    throw invalid('This report names too many cases. Split it, or name fewer cases in each test.');
  // Each report looks at all the results a case has in the run.
  const [full] = await c.sql(
    `select 1 from results where run_case_id = any($1::uuid[]) and test is not null group by run_case_id having count(*) > $2 limit 1`,
    [[...ids.values()].flat(), MAX_RESULTS],
  );
  if (full) throw invalid('A case in this run already has 20,000 automated results. Send these to a new run.');
  await saveAutomated(
    c,
    runId,
    matched.flatMap(({ t, caseId }) =>
      (ids.get(caseId) ?? []).map((runCaseId) => ({
        runCaseId,
        caseId,
        test: t.key,
        status: t.status,
        comment: t.message && t.variant ? `${t.variant}: ${t.message}` : t.message,
        durationMs: t.durationMs,
        flaky: !!t.flaky,
        by: c.actor.userId,
        via: c.actor.via,
      })),
    ),
  );
  await markAutomated(c, [...ids.keys()]);
  const unmatched = [...tests.values()].filter((t) => !match(t).length);
  if (unmatched.length) await keepUnmatched(c, p, runId, unmatched);
  return { results: matched.length, casesCreated: created, unmatched: new Set(unmatched.map(testName)).size };
}

/** A case that automated tests report on is automated. Kept in its history, so a person can see when and why it changed. */
async function markAutomated(c: Ctx, caseIds: string[]) {
  await c.sql(
    `with old as (select * from cases where id = any($2::uuid[]) and method = 'manual' for update),
    kept as (insert into case_versions (workspace_id, case_id, version, changed, snapshot, changed_by)
      select $1, id, version, array['method'], to_jsonb(old) - array['id','workspace_id','project_id'], $3 from old)
    update cases set method = 'automated', version = version + 1, updated_at = now() where id in (select id from old)`,
    [c.workspaceId, caseIds, c.actor.userId],
  );
}

async function keepUnmatched(c: Ctx, p: Project, runId: string, tests: (ReportedTest & { key: string })[]) {
  const one = new Map<string, ReportedTest>();
  for (const t of tests) if (one.get(testName(t))?.status !== 'failed') one.set(testName(t), t);
  const saved = await c.sql(
    `insert into unmatched_tests (workspace_id, project_id, name, title, file, status, message, last_run_id)
    select $1, $2, x.name, x.title, x.file, x.status, x.message, $3 from jsonb_to_recordset($4::jsonb) as x(name text, title text, file text, status text, message text) order by x.name
    on conflict (project_id, name) do update set status = excluded.status, message = excluded.message, last_run_id = excluded.last_run_id, last_seen = now()
    returning id, name, ignored_at`,
    [
      c.workspaceId,
      p.id,
      runId,
      JSON.stringify(
        [...one].map(([name, t]) => ({ name, title: t.title, file: t.file, status: t.status, message: t.message })),
      ),
    ],
  );
  const open = new Map(saved.filter((s) => !s.ignored_at).map((s) => [s.name, s.id]));
  await c.sql(
    `insert into unmatched_results (workspace_id, run_id, unmatched_id, test, status, comment, duration_ms, flaky, created_by, via)
    select $1, $2, x.id, x.test, x.status, x.comment, x.ms, x.flaky, $4, $5 from jsonb_to_recordset($3::jsonb) as x(id uuid, test text, status text, comment text, ms int, flaky boolean)`,
    [
      c.workspaceId,
      runId,
      JSON.stringify(
        tests
          .filter((t) => open.has(testName(t)))
          .map((t) => ({
            id: open.get(testName(t)),
            test: t.key,
            status: t.status,
            comment: t.message && t.variant ? `${t.variant}: ${t.message}` : t.message,
            ms: t.durationMs,
            flaky: !!t.flaky,
          })),
      ),
      c.actor.userId,
      c.actor.via,
    ],
  );
}

/** Moves the results that were waiting for a case into the runs they came from, and takes the tests off the list. */
export async function adopt(c: Ctx, caseByTest: Map<string, string>) {
  if (!caseByTest.size) return;
  const waiting = await c.sql(
    `select unmatched_id, run_id, test, status, comment, duration_ms, flaky, created_by, via, created_at from unmatched_results where unmatched_id = any($1::uuid[]) order by run_id, created_at`,
    [[...caseByTest.keys()]],
  );
  for (const runId of new Set<string>(waiting.map((w) => w.run_id))) {
    // Newest first, because those decide what a case shows.
    const rows = waiting.filter((w) => w.run_id === runId).reverse(),
      ids = await runCaseIds(c, runId, [...new Set(rows.map((w) => caseByTest.get(w.unmatched_id)!))]);
    let count = 0;
    await saveAutomated(
      c,
      runId,
      rows.flatMap((w) => {
        const caseId = caseByTest.get(w.unmatched_id)!;
        const all = ids.get(caseId) ?? [];
        count += all.length;
        // Beyond the limit a result is still kept, but once instead of for every set of values.
        return (count > MAX_RESULTS ? all.slice(0, 1) : all).map((runCaseId) => ({
          runCaseId,
          caseId,
          test: w.test,
          status: w.status,
          comment: w.comment,
          durationMs: w.duration_ms,
          flaky: w.flaky,
          by: w.created_by,
          via: w.via,
          at: w.created_at,
        }));
      }),
    );
  }
  await c.sql(`delete from unmatched_tests where id = any($1::uuid[])`, [[...caseByTest.keys()]]);
}
export async function adoptByName(c: Ctx, p: { id: string }, caseByName: Map<string, string>) {
  const rows = await c.sql(`select id, name from unmatched_tests where project_id = $1 and name = any($2::text[])`, [
    p.id,
    [...caseByName.keys()],
  ]);
  await adopt(c, new Map(rows.map((r) => [r.id, caseByName.get(r.name)!])));
}

export async function newCiRun(
  c: Ctx,
  p: Project,
  b: { name: string; environment?: string; description?: string; source?: 'ci' | 'manual' },
) {
  const number = await takeNumber(c, p.id, 'run');
  const [r] = await c.sql(
    `insert into runs (workspace_id, project_id, number, name, environment, description, source, created_by) values ($1,$2,$3,$4,$5,$6,$7,$8) returning id, number, name, status`,
    [c.workspaceId, p.id, number, b.name, b.environment ?? '', b.description ?? '', b.source ?? 'ci', c.actor.userId],
  );
  return r as { id: string; number: number; name: string; status: string };
}
const isCi = async (c: Ctx, runId: string) =>
  (await c.sql(`select 1 from runs where id = $1 and source = 'ci'`, [runId])).length > 0;
/** A tester's token may finish a run that only automation fills, but not one that people are working through. */
export async function finishCiRun(c: Ctx, run: { id: string }) {
  if (!(await isCi(c, run.id))) throw conflict('People test in this run too, so a person has to finish it in QORE.');
  await c.sql(`update runs set status = 'finished', finished_at = now(), updated_at = now() where id = $1`, [run.id]);
}
/** Refreshes open screens without a line in the activity feed. */
export const nudge = (c: Ctx, p: Project, type: string, ref: string) =>
  c.sql(`select pg_notify($1, $2)`, [
    LIVE_CHANNEL,
    live(c.workspaceId, { type, projectKey: p.key, ref, actorId: c.actor.userId }),
  ]);

const flag = z.enum(['true', 'false']).optional();
export const importQuery = z.object({
  format: z.enum(REPORT_FORMATS).default('auto').describe('Worked out from the file unless you say'),
  run: z.string().trim().max(300).optional().describe('A name for the new run'),
  runNumber: z.coerce.number().int().positive().optional().describe('Add to this open run instead'),
  environment: z.string().trim().max(100).optional(),
  createMissing: flag.describe('Create a case for each test that matches none, instead of listing it for review'),
  finish: flag.describe(
    'Finish the run afterwards. A new run finishes unless this is false. A run that people test in too stays open',
  ),
});
/** Reads a report from a form's "file" or from the request body, and saves it. */
export async function importReport(c: Ctx, defaults: { createMissing: boolean }) {
  await writableProject(c, c.params.project);
  return async (): Promise<ImportSummary> => {
    const tooLarge = new ApiError(413, 'too_large', 'The report is over 20 MB. Split it into several.'),
      limits = { max: MAX_BYTES + 100_000, ms: READ_MS, tooLarge };
    let source: string,
      q = c.query as z.output<typeof importQuery>;
    if ((c.request.headers.get('content-type') ?? '').startsWith('multipart/form-data')) {
      const f = await readBody(c.request, (b) => b.formData(), {
          ...limits,
          unreadable: invalid('The form could not be read.'),
        }),
        file = f.get('file');
      if (!(file instanceof Blob)) throw invalid('Attach the report as "file".', { file: 'Choose a report.' });
      source = await file.text();
      const given = Object.fromEntries([...f].filter(([, v]) => typeof v === 'string' && v !== '')),
        read = importQuery.safeParse({ ...q, ...given });
      if (!read.success)
        throw invalid('Check the highlighted fields.', {
          [String(read.error.issues[0].path[0])]: read.error.issues[0].message,
        });
      q = read.data;
    } else
      source = await readBody(c.request, (b) => b.text(), {
        ...limits,
        unreadable: invalid('The report could not be read. Send it again.'),
      });
    if (source.length > MAX_BYTES) throw tooLarge;
    const tests = parseReport(source, q.format);
    return c.again((d) => saveReport(d, tests, q, defaults));
  };
}
async function saveReport(
  c: Ctx,
  tests: ReportedTest[],
  q: z.output<typeof importQuery>,
  defaults: { createMissing: boolean },
): Promise<ImportSummary> {
  const p = await writableProject(c, c.params.project),
    run = q.runNumber
      ? await openRun(c, p.id, q.runNumber)
      : await newCiRun(c, p, { name: q.run || 'Automated tests', environment: q.environment });
  const saved = await ingest(
    c,
    p,
    run.id,
    tests,
    q.createMissing ? q.createMissing === 'true' : defaults.createMissing,
  );
  // One CI script serves every run, so asking to finish a run that people test in too just leaves it open for them.
  const finish = q.runNumber ? q.finish === 'true' && (await isCi(c, run.id)) : q.finish !== 'false';
  if (finish) await finishCiRun(c, run as any);
  const out = await findRun(c, p.id, run.number);
  await c.record({
    event: finish ? 'run.finished' : 'run.imported',
    summary: `sent ${saved.results} automated results to run ${run.number}`,
    type: 'run',
    ref: String(run.number),
    projectId: p.id,
    projectKey: p.key,
    data: { number: run.number, name: run.name, counts: out.counts },
  });
  return { run: out as any, ...saved };
}
export async function unmatchedById(c: Ctx, projectId: string, ids: string[]) {
  const rows = await c.sql(
    `select id, name, title, file from unmatched_tests where project_id = $1 and id = any($2::uuid[]) order by name for update`,
    [projectId, ids],
  );
  if (rows.length !== new Set(ids).size) throw notFound('One of those tests');
  return rows as { id: string; name: string; title: string; file: string }[];
}
