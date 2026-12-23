import { type Suite } from '@qore/shared/types';

/** Suites in display order with their depth, and counts that include nested suites. */
export function flatten(suites: Suite[]) {
  const out: (Suite & { depth: number; total: number; path: string })[] = [];
  const walk = (parent: string | null, depth: number, path: string): number =>
    suites
      .filter((s) => s.parentId === parent)
      .reduce((sum, s) => {
        const row = { ...s, depth, total: 0, path: path ? `${path} / ${s.name}` : s.name };
        out.push(row);
        row.total = s.caseCount + walk(s.id, depth + 1, row.path);
        return sum + row.total;
      }, 0);
  walk(null, 0, '');
  return out;
}

export const suiteOptions = (suites: Suite[]) => [
  { value: '', label: 'No suite' },
  ...flatten(suites).map((s) => ({ value: s.id, label: s.path })),
];
