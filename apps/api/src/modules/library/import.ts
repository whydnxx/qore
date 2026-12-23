import { invalid, type Ctx } from '../../kernel.ts';
import { insertCases, type CaseInput } from '../cases.ts';
import { workflow } from '../workspace.ts';
import { fieldsFor, fieldValue, memberIds } from './fields.ts';
import { parseCases } from './parse/index.ts';
import { MAX_SUITE_DEPTH, type ImportReport } from '@qore/shared/library';
import type { CaseType, Method, Priority, Severity, Step } from '@qore/shared/types';
import { tooDeep, type Draft } from './parse/draft.ts';

const MAX_CASES = 10_000;
const words = <T extends string>(o: Record<T, string>) =>
  new Map(
    Object.entries<string>(o).flatMap(([k, l]) =>
      [k, ...l.split('|')].filter(Boolean).map((w) => [w, k as T] as const),
    ),
  );
const PRIORITY = words<Priority>({
  high: 'critical|highest|urgent|blocker|p0|p1|must|tinggi',
  medium: 'normal|moderate|p2|should|sedang',
  low: 'lowest|minor|trivial|p3|p4|could|rendah',
});
const SEVERITY = words<Severity>({
  critical: 'blocker|s0|s1|highest',
  major: 'normal|high|s2|medium',
  minor: 'low|s3',
  trivial: 'lowest|s4',
});
const TYPE = words<CaseType>({
  functional: 'functionality|functional test',
  smoke: 'smoke & sanity|sanity|smoke test',
  regression: 'regression test',
  security: 'security test',
  usability: 'accessibility|ui|ux',
  performance: 'load|stress',
  acceptance: 'uat|user acceptance',
  other: 'compatibility|integration|exploratory|destructive|automated',
});
const METHOD = words<Method>({
  manual: 'is-not-automated|to-be-automated|not automated|no|none|false|0',
  automated: 'yes|true|1|automation',
});

/** Reads a file of cases. Adds them unless this is a preview; the two go through the same steps, so they agree. */
export async function importCases(
  c: Ctx,
  project: { id: string; key: string },
  bytes: Uint8Array,
  o: { mapping: string[] | null; suiteId: string | null; skipExisting: boolean; preview: boolean },
): Promise<ImportReport> {
  const fields = await fieldsFor(c, project.id),
    parsed = parseCases(bytes, fields, o.mapping);
  if (parsed.drafts.length > MAX_CASES)
    throw invalid(`A file can hold up to ${MAX_CASES.toLocaleString('en')} cases. Split it into several.`);
  const counts = new Map<string, number>(),
    warn = (m: string) => counts.set(m, (counts.get(m) ?? 0) + 1);

  // ---- where things go
  const rows = await c.sql(
    `select id, parent_id, name from suites where project_id = $1 order by position, created_at`,
    [project.id],
  );
  const byPath = new Map<string, string>(),
    pathOf = (parent: string | null, names: string[]) => JSON.stringify([parent, ...names]);
  const index = (parent: string | null, names: string[]) => {
    for (const s of rows.filter((x) => x.parent_id === parent)) {
      const at = [...names, s.name],
        k = pathOf(null, at);
      if (!byPath.has(k)) byPath.set(k, s.id);
      index(s.id, at);
    }
  };
  index(null, []);
  let above: string[] = [];
  if (o.suiteId) {
    const found = [...byPath].find(([, id]) => id === o.suiteId);
    if (!found) throw invalid('That suite is not in this project.');
    above = JSON.parse(found[0]).slice(1);
  }
  const clean = (path: string[]) => {
    if (above.length + path.length > MAX_SUITE_DEPTH) throw tooDeep();
    return [...above, ...path.map((n) => n.trim().slice(0, 120)).filter(Boolean)];
  };
  const wanted = new Map<string, string[]>();
  const want = (path: string[]) => {
    for (let i = 1; i <= path.length; i++) {
      const at = path.slice(0, i),
        k = pathOf(null, at);
      if (!byPath.has(k)) wanted.set(k, at);
    }
  };

  // ---- cases that are already here
  const here = new Set(
      (
        await c.sql(`select suite_id, lower(title) as t from cases where project_id = $1 and deleted_at is null`, [
          project.id,
        ])
      ).map((r) => `${r.suite_id ?? ''} ${r.t}`),
    ),
    usedNames = new Set(
      (
        await c.sql(
          `select automation_id from cases where project_id = $1 and deleted_at is null and automation_id is not null`,
          [project.id],
        )
      ).map((r) => r.automation_id),
    );
  const people = await c.sql(
      `select u.id, lower(u.name) as name, lower(u.email) as email from users u join members m on m.user_id = u.id where m.removed_at is null`,
    ),
    ids = await memberIds(c),
    flow = await workflow(c, 'case'),
    category = (k: string) => flow.statuses.find((s) => s.category === k)?.key;
  const STATUS: Record<string, string | undefined> = {
    actual: category('active'),
    active: category('active'),
    approved: category('active'),
    draft: category('open'),
    design: category('open'),
    deprecated: category('done'),
    obsolete: category('done'),
  };

  const pick = <T extends string>(map: Map<string, T>, v: string, what: string, fallback: T): T => {
    const k = v.trim().toLowerCase();
    if (!k || k === 'undefined') return fallback;
    const hit = map.get(k);
    if (!hit) warn(`The ${what} "${v.slice(0, 40)}" is not used here. Those cases get "${fallback}".`);
    return hit ?? fallback;
  };
  const cut = (v: string, max: number) => {
    if (v.length <= max) return v;
    warn('Some text is longer than QORE allows and is shortened.');
    return v.slice(0, max);
  };
  const step = (s: Step): Step => ({ action: cut(s.action, 5000), expected: cut(s.expected, 5000) });
  const status = (v: string) => {
    const k = v.trim().toLowerCase();
    if (!k) return undefined;
    const hit =
      flow.statuses.find((s) => s.key === k || s.label.toLowerCase() === k)?.key ??
      // A file can say "constructor", which every object has.
      (Object.hasOwn(STATUS, k) ? STATUS[k] : undefined);
    if (!hit)
      warn(`The status "${v.slice(0, 40)}" is not in your workflow. Those cases get "${flow.statuses[0].label}".`);
    return hit;
  };
  const custom = (d: Draft) => {
    const out: Record<string, unknown> = {};
    for (const [name, raw] of d.custom) {
      if (raw === '' || raw === null || raw === undefined || (Array.isArray(raw) && !raw.length)) continue;
      const f =
        fields.find((x) => x.id === name) ??
        fields.find((x) => x.name.trim().toLowerCase() === name.trim().toLowerCase());
      if (!f) {
        warn(`The field "${name}" is left out. To keep it, add a custom field with that name first.`);
        continue;
      }
      let v: unknown = raw;
      if (f.type === 'choices' && typeof v === 'string')
        v = v
          .split(/[,;\n]/)
          .map((x) => x.trim())
          .filter(Boolean);
      if (f.type === 'checkbox') v = /^(true|yes|1|x|ya)$/i.test(String(v));
      if (f.type === 'person')
        v = people.find((p) => [p.id, p.name, p.email].includes(String(raw).toLowerCase()))?.id ?? '?';
      if (f.type === 'text' && Array.isArray(v)) v = v.join(', ');
      const r = fieldValue(f, v, ids);
      if ('problem' in r) warn(`Some values do not fit the field "${f.name}" and are left out.`);
      else if (r.value !== null) out[f.id] = r.value;
    }
    return Object.fromEntries(Object.entries(out).sort(([a], [b]) => (a < b ? -1 : 1)));
  };

  for (const s of parsed.suites) want(clean(s));
  const ready: { path: string[]; draft: Draft; body: CaseInput }[] = [];
  let existing = 0;
  for (const d of parsed.drafts) {
    const title = cut(d.title.replace(/\s+/g, ' ').trim(), 300),
      path = clean(d.suite),
      at = byPath.get(pathOf(null, path));
    if (!title) {
      warn('A case with no title is left out.');
      continue;
    }
    if (o.skipExisting && (!path.length || at) && here.has(`${at ?? ''} ${title.toLowerCase()}`)) {
      existing++;
      continue;
    }
    want(path);
    let automationId: string | null = d.automationId.slice(0, 500) || null;
    if (automationId && usedNames.has(automationId)) {
      warn('Some automated test names are already used by another case and are left out.');
      automationId = null;
    }
    if (automationId) usedNames.add(automationId);
    let parameters = d.parameters ?? undefined;
    if (parameters && (parameters.names.length > 10 || parameters.rows.length > 100)) {
      warn('Some cases have more than 10 parameters or 100 combinations. Their parameters are left out.');
      parameters = undefined;
    }
    if (parameters)
      parameters = {
        names: parameters.names.map((n) => n.replace(/[{}]/g, '').trim().slice(0, 60)),
        rows: parameters.rows.map((r) => r.map((v) => cut(v, 1000))),
      };
    if (d.steps.length > 200) warn('Some cases have more than 200 steps. The rest are left out.');
    ready.push({
      path,
      draft: d,
      body: {
        title,
        description: cut(d.description, 20_000),
        preconditions: cut(d.preconditions, 20_000),
        steps: d.steps.slice(0, 200).map((s) => (s.sharedTitle ? s : step(s))),
        priority: pick(PRIORITY, d.priority, 'priority', 'medium'),
        severity: pick(SEVERITY, d.severity, 'severity', 'major'),
        type: pick(TYPE, d.type, 'type', d.type ? 'other' : 'functional'),
        method: pick(METHOD, d.method, 'method', automationId ? 'automated' : 'manual'),
        status: status(d.status),
        tags: [...new Set(d.tags.map((t) => t.trim().slice(0, 40)).filter(Boolean))].slice(0, 30),
        automationId,
        parameters,
        custom: custom(d),
      },
    });
  }
  const report: ImportReport = {
    format: parsed.format,
    columns: parsed.columns,
    total: ready.length,
    created: null,
    existing,
    suites: wanted.size,
    sample: ready
      .slice(0, 5)
      .map((r) => ({ title: r.body.title!, suite: r.path.join(' / '), steps: r.body.steps!.length })),
    warnings: [
      ...parsed.warnings,
      ...[...counts].slice(0, 20).map(([m, n]) => (n > 1 ? `${m} (${n} times)` : m)),
      ...(counts.size > 20 ? [`And ${counts.size - 20} more like these.`] : []),
    ],
  };
  if (o.preview) return report;
  if (!ready.length)
    throw invalid(
      existing ? 'Every case in that file is already here.' : 'There are no test cases to import in that file.',
    );

  // ---- save
  const [{ n: last }] = await c.sql(
    `select coalesce(max(position) filter (where position < 999999), 0)::int as n from suites where project_id = $1`,
    [project.id],
  );
  let position = last;
  for (const [k, path] of wanted) {
    const parent = path.length > 1 ? byPath.get(pathOf(null, path.slice(0, -1)))! : null;
    const [s] = await c.sql(
      `insert into suites (workspace_id, project_id, parent_id, name, position) values ($1,$2,$3,$4,$5) returning id`,
      [c.workspaceId, project.id, parent, path.at(-1), ++position],
    );
    byPath.set(k, s.id);
  }
  const shared = new Map<string, string>();
  const sharedId = async (title: string, inside: Step[]) => {
    const steps = JSON.stringify(inside.map(step)),
      k = `${title}\n${steps}`;
    if (!shared.has(k)) {
      const [old] = await c.sql(
        `select id from shared_steps where project_id = $1 and title = $2 and steps = $3::jsonb and deleted_at is null limit 1`,
        [project.id, title, steps],
      );
      shared.set(
        k,
        old?.id ??
          (
            await c.sql(
              `insert into shared_steps (workspace_id, project_id, title, steps) values ($1,$2,$3,$4) returning id`,
              [c.workspaceId, project.id, title, steps],
            )
          )[0].id,
      );
    }
    return shared.get(k)!;
  };
  for (const r of ready) {
    r.body.suiteId = r.path.length ? byPath.get(pathOf(null, r.path)) : null;
    const steps: Step[] = [];
    for (const s of r.body.steps as Draft['steps'])
      steps.push(
        s.sharedTitle
          ? { action: '', shared: await sharedId(s.sharedTitle.slice(0, 300), s.steps ?? []), expected: '' }
          : s,
      );
    r.body.steps = steps;
  }
  const made = await insertCases(
    c,
    project,
    ready.map((r) => r.body),
  );
  await c.record({
    event: 'case.imported',
    summary: `imported ${made.length} test case${made.length === 1 ? '' : 's'}`,
    type: 'project',
    ref: project.key,
    projectId: project.id,
    projectKey: project.key,
    data: { count: made.length, format: parsed.format },
  });
  return { ...report, created: made.length };
}
