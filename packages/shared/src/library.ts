import type { Step } from './types.ts';

export const FIELD_TYPES = ['text', 'number', 'choice', 'choices', 'checkbox', 'date', 'person'] as const;
export type FieldType = (typeof FIELD_TYPES)[number];
export const FIELD_LABEL: Record<FieldType, string> = {
  text: 'Text',
  number: 'Number',
  choice: 'One choice',
  choices: 'Several choices',
  checkbox: 'Checkbox',
  date: 'Date',
  person: 'Person',
};
export interface CustomField {
  id: string;
  name: string;
  type: FieldType;
  /** For the two choice types. Cases store the option's id, so a label can change. */
  options: { id: string; label: string }[];
  required: boolean;
  hint: string;
  /** null: on every project. */
  projectKey: string | null;
  /** How many cases have a value. */
  used: number;
}
export interface SharedStep {
  id: string;
  title: string;
  steps: Step[];
  version: number;
  /** How many cases use it. */
  used: number;
  updatedAt: string;
}
/** A table of test data: each row is one set of values, and becomes its own entry in a run. */
export interface Parameters {
  names: string[];
  rows: string[][];
}
export const NO_PARAMETERS: Parameters = { names: [], rows: [] };

/** Puts values into {{name}} placeholders. A name with no value is left as it is, so a typo is visible. */
export const PLACEHOLDER = /\{\{([^{}]+)\}\}/g;
export const fill = (text: string, names: string[], row: string[]) =>
  text.replace(PLACEHOLDER, (all, name: string) => {
    const wanted = name.trim().toLowerCase(),
      i = names.findIndex((n) => n.toLowerCase() === wanted);
    return i < 0 ? all : (row[i] ?? '');
  });
/** Every combination of the values already used in each column. */
export function combinations(rows: string[][], width: number): string[][] {
  const columns = Array.from({ length: width }, (_, i) => [...new Set(rows.map((r) => r[i] ?? ''))].filter(Boolean));
  return columns.reduce<string[][]>(
    (all, values) => all.flatMap((r) => (values.length ? values : ['']).map((v) => [...r, v])),
    [[]],
  );
}
/** Shared steps replaced by the steps inside them. */
export const flatSteps = (steps: Step[]): Step[] => steps.flatMap((s) => (s.shared ? (s.steps ?? []) : [s]));

/** How shared steps are shown to an AI model that rewrites a case: one step it must hand back untouched. */
export const SHARED_MARK = '[[shared';
export const markShared = (steps: Step[]): Step[] =>
  steps.map((s, i) =>
    s.shared
      ? {
          action:
            `${SHARED_MARK} ${i + 1}]] ${s.action}: ${(s.steps ?? []).map((x) => [x.action, x.expected].filter(Boolean).join(' => ')).join('; ')}`.slice(
              0,
              5000,
            ),
          expected: '',
        }
      : { action: s.action, expected: s.expected },
  );
/** Puts the shared steps back into the model's answer. `lost` holds the ones it dropped. */
export function unmarkShared(answer: Step[], original: Step[]): { steps: Step[]; lost: Step[] } {
  const used = new Set<number>();
  const steps = answer.flatMap((s) => {
    const n = /^\[\[shared (\d+)\]\]/.exec(s.action.trim())?.[1];
    if (!n) return [s];
    const i = Number(n) - 1;
    if (!original[i]?.shared || used.has(i)) return [];
    used.add(i);
    return [original[i]];
  });
  return { steps, lost: original.filter((s, i) => s.shared && !used.has(i)) };
}

export interface CaseQuery {
  suite?: string;
  q?: string;
  priority?: string;
  severity?: string;
  type?: string;
  method?: string;
  status?: string;
  tag?: string;
  result?: string;
  /** Values by custom field id, as JSON. */
  custom?: string;
}
export interface SavedFilter {
  id: string;
  name: string;
  query: CaseQuery;
  shared: boolean;
  mine: boolean;
  owner: string | null;
}

/** Finds a case in a run's address. One with parameters is there several times, so its number is not enough. */
export const refOf = (c: { number: number; variant: number }) =>
  c.variant ? `${c.number}.${c.variant}` : String(c.number);

export const IMPORT_FORMATS = {
  csv: 'CSV',
  'testrail-csv': 'TestRail CSV',
  'testrail-xml': 'TestRail XML',
  'qase-csv': 'Qase CSV',
  'qase-json': 'Qase JSON',
  'qore-json': 'QORE JSON',
} as const;
export type ImportFormat = keyof typeof IMPORT_FORMATS;
/** What a CSV column can become. A custom field is "field:" and its id. */
/** Reading and drawing a tree of suites costs more with every level. */
export const MAX_SUITE_DEPTH = 20;
export const IMPORT_TARGETS: Record<string, string> = {
  title: 'Title',
  suite: 'Suite',
  description: 'Description',
  note: 'Add to description',
  preconditions: 'Before you start',
  step: 'Step: what to do',
  expected: 'Step: what should happen',
  priority: 'Priority',
  severity: 'Severity',
  type: 'Type',
  method: 'Method',
  status: 'Status',
  tags: 'Tags',
  automationId: 'Automated test name',
  parameters: 'Parameters',
  id: 'ID (tells cases apart)',
};
export interface ImportReport {
  format: ImportFormat;
  /** Only for CSV files whose columns can be chosen. */
  columns: { name: string; example: string; target: string }[] | null;
  /** Cases ready to be added. */
  total: number;
  /** Set once they have been added. */
  created: number | null;
  existing: number;
  suites: number;
  sample: { title: string; suite: string; steps: number }[];
  warnings: string[];
}
