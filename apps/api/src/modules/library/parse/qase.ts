import { invalid } from '../../../kernel.ts';
import { MAX_SUITE_DEPTH } from '@qore/shared/library';
import type { Step } from '@qore/shared/types';
import {
  draft,
  type Draft,
  isObject,
  list,
  type Parsed,
  plain,
  readParameters,
  tooDeep,
  withNotes,
  words,
  zipSteps,
} from './draft.ts';

// ---- Qase CSV
export function qaseCsv(rows: string[][]): Omit<Parsed, 'columns' | 'format'> {
  const header = rows[0].map((h) => h.trim().toLowerCase()),
    suites = new Map<string, { name: string; parent: string }>(),
    drafts: Draft[] = [],
    warnings: string[] = [];
  // Reversed, so that the first of two equal headings wins.
  const at = new Map(header.map((h, i): [string, number] => [h, i]).reverse()),
    raw = (r: string[], k: string) => r[at.get(k) ?? -1] ?? '',
    get = (r: string[], k: string) => raw(r, k).trim();
  for (const r of rows.slice(1)) {
    const id = get(r, 'suite_id');
    if (id && !suites.has(id))
      suites.set(id, { name: get(r, 'suite') || `Suite ${id}`, parent: get(r, 'suite_parent_id') });
  }
  const path = (id: string, seen: string[] = []): string[] => {
    if (seen.length > MAX_SUITE_DEPTH) throw tooDeep();
    const s = suites.get(id);
    return !s || seen.includes(id) ? [] : [...path(s.parent, [...seen, id]), s.name];
  };
  let lost = 0;
  for (const r of rows.slice(1)) {
    if (get(r, 'suite_without_cases')) continue;
    if (!get(r, 'title')) {
      lost++;
      continue;
    }
    drafts.push(
      draft({
        title: get(r, 'title'),
        suite: path(get(r, 'suite_id')),
        description: withNotes(plain(get(r, 'description')), [['Afterwards', plain(get(r, 'postconditions'))]]),
        preconditions: plain(get(r, 'preconditions')),
        steps: zipSteps(raw(r, 'steps_actions'), raw(r, 'steps_result'), raw(r, 'steps_data')),
        priority: get(r, 'priority'),
        severity: get(r, 'severity'),
        type: get(r, 'type'),
        method: get(r, 'automation'),
        status: get(r, 'status'),
        tags: words(get(r, 'tags')),
        parameters: readParameters(get(r, 'parameters')),
      }),
    );
  }
  if (lost) warnings.push(`${lost} rows have no title and are left out.`);
  const filled = new Set<number>();
  for (const r of rows.slice(1)) for (const [i, v] of r.entries()) if (v.trim()) filled.add(i);
  const custom = header.filter((h, i) => /^cf_\d+$/.test(h) && filled.has(i));
  if (custom.length)
    warnings.push(
      `Custom fields are left out, because a Qase CSV gives only their numbers (${custom.join(', ')}). The JSON export has their names.`,
    );
  return { drafts, suites: [...suites.keys()].map((id) => path(id)), warnings };
}

// ---- Qase JSON. Older exports use numbers where newer ones use words.
const QASE = {
  priority: ['', 'high', 'medium', 'low'],
  severity: ['', 'blocker', 'critical', 'major', 'normal', 'minor', 'trivial'],
  type: ['other', 'functional', 'smoke', 'regression', 'security', 'usability', 'performance', 'acceptance'],
  automation: ['is-not-automated', 'automated', 'to-be-automated'],
  status: ['actual', 'draft', 'deprecated'],
};

export function qaseJson(doc: any): Omit<Parsed, 'columns' | 'format'> {
  const drafts: Draft[] = [],
    suites: string[][] = [],
    warnings: string[] = [];
  let files = 0;
  const word = (k: keyof typeof QASE, v: unknown) => (typeof v === 'number' ? (QASE[k][v] ?? '') : plain(v));
  // One list for all levels: a list for each would hold the inner steps again and again.
  const steps = (l: unknown, out: Step[] = [], depth = 1): Step[] => {
    if (depth > 20) throw invalid('Steps can be at most 20 levels deep.');
    for (const s of list(l).filter(isObject)) {
      const data = plain(s.data),
        action = [plain(s.action), data && `Data: ${data}`].filter(Boolean).join('\n'),
        expected = plain(s.expected_result);
      if (action || expected) out.push({ action, expected });
      if (list(s.steps).length) steps(s.steps, out, depth + 1);
    }
    return out;
  };
  const one = (k: any, suite: string[]) => {
    files += list(k.attachments).length;
    drafts.push(
      draft({
        title: plain(k.title),
        suite,
        description: withNotes(plain(k.description), [['Afterwards', plain(k.postconditions)]]),
        preconditions: plain(k.preconditions),
        steps: typeof k.steps === 'string' ? zipSteps(k.steps, '') : steps(k.steps),
        priority: word('priority', k.priority),
        severity: word('severity', k.severity),
        type: word('type', k.type),
        method: word('automation', k.automation),
        status: word('status', k.status),
        tags: list(k.tags)
          .map((t) => plain(isObject(t) ? (t.title ?? t.name) : t))
          .filter(Boolean),
        parameters: readParameters(k.parameters ?? k.params),
        custom: list(k.custom_fields)
          .filter(isObject)
          .map((f) => [plain(f.title ?? f.name), f.value]),
      }),
    );
  };
  const walk = (s: any, above: string[]) => {
    if (above.length >= MAX_SUITE_DEPTH) throw tooDeep();
    const at = [...above, plain(s.title ?? s.name) || 'Unnamed suite'];
    suites.push(at);
    for (const k of list(s.cases).filter(isObject)) one(k, at);
    for (const x of list(s.suites ?? s.children).filter(isObject)) walk(x, at);
  };
  for (const s of list(doc.suites).filter(isObject)) walk(s, []);
  for (const k of list(doc.cases).filter(isObject)) one(k, []);
  if (files) warnings.push(`${files} attachments are left out. Add the files to the cases by hand.`);
  return { drafts, suites, warnings };
}
