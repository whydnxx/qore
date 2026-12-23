import { draft, type Draft, readParameters, suitePath, withNotes, words, zipSteps } from './draft.ts';

// CSV with columns to choose
const HEADERS: [target: string, names: RegExp][] = [
  ['title', /^(title|name|summary|test ?case|test ?case (title|name)|case title|scenario|judul)$/],
  ['suite', /^(suite|suites|section hierarchy|sections hierarchy|folder|module|feature|component|suite path)$/],
  ['description', /^(description|objective|goal|deskripsi)$/],
  ['preconditions', /^(preconditions?|pre-?conditions?|before you start|prerequisites?|prasyarat)$/],
  ['step', /^(steps?|steps \(step\)|test steps?|actions?|step actions?|step description|langkah)$/],
  ['expected', /^(expected|expected results?|steps \(expected result\)|step results?|result|hasil yang diharapkan)$/],
  ['priority', /^(priority|prioritas)$/],
  ['severity', /^severity$/],
  ['type', /^(type|test type|case type)$/],
  ['method', /^(method|automation|automation status|automated|execution type)$/],
  ['status', /^(status|state)$/],
  ['tags', /^(tags?|labels?)$/],
  ['automationId', /^(automated test name|automation id|test id in code)$/],
  ['parameters', /^(parameters|params)$/],
  ['id', /^(id|case id|key|test ?case id|no|number)$/],
];

export function guess(header: string[], fields: { id: string; name: string }[], testrail: boolean) {
  const taken = new Set<string>(),
    names = header.map((h) => h.trim().toLowerCase()),
    separated = names.includes('steps (step)');
  return names.map((h, i) => {
    const field = fields.find((f) => f.name.trim().toLowerCase() === h);
    let target = HEADERS.find(([, re]) => re.test(h))?.[0] ?? (field ? `field:${field.id}` : '');
    if (testrail) {
      // Both kinds of step are exported. The separated ones say more, so they win when they are there.
      if (separated && (h === 'steps' || h === 'expected result')) target = '';
      if (h === 'references') target ||= 'note';
      if (h === 'steps (additional info)') target = '';
    }
    if (target && target !== 'note' && taken.has(target)) target = '';
    taken.add(target);
    return { name: header[i].trim() || `Column ${i + 1}`, target };
  });
}

export function mapped(rows: string[][], targets: string[], names: string[], cell: (v: string) => string) {
  // Only '' and 'note' can be there twice, and neither is looked up. What depends on the heading is worked out once, and
  // each row walks its own cells, so a file with many columns and many short rows stays quick.
  const at = new Map(targets.map((t, i) => [t, i])),
    get = (r: string[], t: string) => cell(r[at.get(t) ?? -1] ?? ''),
    drafts: Draft[] = [],
    lost: number[] = [];
  let id = '';
  for (const [n, r] of rows.entries()) {
    const title = get(r, 'title'),
      rowId = get(r, 'id'),
      step = { action: get(r, 'step'), expected: get(r, 'expected') };
    // Further steps of a case sit on rows of their own, with the title left out or the same ID repeated.
    const more = drafts.length > 0 && (rowId ? rowId === id : !title);
    if (more) {
      if (step.action || step.expected) drafts.at(-1)!.steps.push(step);
      continue;
    }
    if (!title) {
      lost.push(n + 2);
      continue;
    }
    id = rowId;
    drafts.push(
      draft({
        title,
        suite: suitePath(get(r, 'suite')),
        description: withNotes(
          get(r, 'description'),
          // The heading is repeated in every case, so only its start is used.
          r.flatMap((v, i): [string, string][] => (targets[i] === 'note' ? [[names[i].slice(0, 120), cell(v)]] : [])),
        ),
        preconditions: get(r, 'preconditions'),
        steps: step.action || step.expected ? [step] : [],
        priority: get(r, 'priority'),
        severity: get(r, 'severity'),
        type: get(r, 'type'),
        method: get(r, 'method'),
        status: get(r, 'status'),
        tags: words(get(r, 'tags')),
        automationId: get(r, 'automationId'),
        parameters: readParameters(get(r, 'parameters')),
        custom: r.flatMap((v, i): [string, unknown][] =>
          targets[i]?.startsWith('field:') ? [[targets[i].slice(6), cell(v)]] : [],
        ),
      }),
    );
  }
  // One row and a numbered list in the cell: each number is a step.
  for (const d of drafts)
    if (
      d.steps.length === 1 &&
      /^\s*1[.)]\s/.test(d.steps[0].action) &&
      /^[^\S\n\r\u2028\u2029]*2[.)]\s/m.test(d.steps[0].action)
    ) {
      const { action, expected } = d.steps[0],
        steps = zipSteps(action, '');
      if (/^\s*1[.)]\s/.test(expected)) d.steps = zipSteps(action, expected);
      else {
        steps.at(-1)!.expected = expected;
        d.steps = steps;
      }
    }
  return { drafts, lost };
}
