import { XMLParser } from 'fast-xml-parser';
import { invalid } from '../../../kernel.ts';
import { MAX_SUITE_DEPTH } from '@qore/shared/library';
import { draft, type Draft, isObject, list, type Parsed, plain, tooDeep, withNotes } from './draft.ts';

export function testrailXml(text: string): Omit<Parsed, 'columns' | 'format'> {
  if (/<!DOCTYPE|<!ENTITY/i.test(text)) throw invalid('The file must not contain a DOCTYPE.');
  let doc: any;
  try {
    doc = new XMLParser({
      ignoreAttributes: true,
      parseTagValue: false,
      isArray: (n) => ['section', 'case', 'step', 'item'].includes(n),
    }).parse(text, true);
  } catch {
    throw invalid('That file is not valid XML.');
  }
  const root = doc.suite ?? doc.suites?.suite ?? (doc.sections ? doc : null);
  if (!root) throw invalid('That XML file is not a TestRail export of test cases: it has no <suite> or <sections>.');
  const drafts: Draft[] = [],
    suites: string[][] = [];
  // A choice is {id, value}; several are a list of <item>.
  const value = (v: any): unknown =>
    isObject(v)
      ? v.item
        ? list(v.item).map(value)
        : v.value !== undefined
          ? plain(v.value)
          : plain(v.name)
      : plain(v);
  const known = ['preconds', 'steps', 'expected', 'steps_separated', 'mission', 'goals', 'automation_type'];
  const one = (k: any, suite: string[]) => {
    const x = isObject(k.custom) ? k.custom : {},
      separated = list(x.steps_separated?.step)
        .filter(isObject)
        .map((s) => ({
          action: [plain(s.content), plain(s.additional_info) && `Data: ${plain(s.additional_info)}`]
            .filter(Boolean)
            .join('\n'),
          expected: plain(s.expected),
        }));
    const automated = String(value(x.automation_type) ?? '').toLowerCase();
    drafts.push(
      draft({
        title: plain(k.title),
        suite,
        description: withNotes('', [
          ['Mission', plain(x.mission)],
          ['Goals', plain(x.goals)],
          ['References', plain(k.references)],
        ]),
        preconditions: plain(x.preconds),
        steps: separated.length
          ? separated
          : plain(x.steps) || plain(x.expected)
            ? [{ action: plain(x.steps), expected: plain(x.expected) }]
            : [],
        priority: plain(k.priority) && testrailPriority(plain(k.priority)),
        type: plain(k.type),
        method: !automated || automated === 'none' ? 'manual' : 'automated',
        custom: Object.keys(x)
          .filter((n) => !known.includes(n))
          .map((n) => [n.replace(/_/g, ' '), value(x[n])]),
      }),
    );
  };
  const walk = (s: any, above: string[]) => {
    if (above.length >= MAX_SUITE_DEPTH) throw tooDeep();
    const at = [...above, plain(s.name) || 'Unnamed section'];
    suites.push(at);
    for (const k of list(s.cases?.case)) if (isObject(k)) one(k, at);
    for (const n of list(s.sections?.section)) if (isObject(n)) walk(n, at);
  };
  const all = Array.isArray(root) ? root : [root];
  for (const r of all) {
    // With several suites in one file, each keeps its own name at the top.
    const above = all.length > 1 ? [plain(r.name) || 'Unnamed suite'] : [];
    for (const s of list(r.sections?.section)) if (isObject(s)) walk(s, above);
  }
  return { drafts, suites, warnings: [] };
}

/** TestRail counts up to the most important, by number or as "4 - Must Test". Everyone else counts down. */
export const testrailPriority = (v: string) => {
  const n = /^(\d)\b/.exec(v)?.[1];
  return n ? (n === '1' ? 'low' : n === '2' ? 'medium' : 'high') : v;
};
