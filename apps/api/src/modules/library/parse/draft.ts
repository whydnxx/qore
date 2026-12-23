import { invalid } from '../../../kernel.ts';
import { MAX_SUITE_DEPTH, type ImportFormat, type Parameters } from '@qore/shared/library';
import type { Step } from '@qore/shared/types';

/** A case as it came from a file: words are still the other tool's, and custom fields are by name. */
export interface Draft {
  title: string;
  suite: string[];
  description: string;
  preconditions: string;
  steps: (Step & { sharedTitle?: string })[];
  priority: string;
  severity: string;
  type: string;
  method: string;
  status: string;
  tags: string[];
  automationId: string;
  parameters: Parameters | null;
  custom: [field: string, value: unknown][];
}

export interface Parsed {
  format: ImportFormat;
  drafts: Draft[];
  /** Suites that may hold no case. */
  suites: string[][];
  columns: { name: string; example: string; target: string }[] | null;
  warnings: string[];
}

export const draft = (d: Partial<Draft>): Draft => ({
  title: '',
  suite: [],
  description: '',
  preconditions: '',
  steps: [],
  priority: '',
  severity: '',
  type: '',
  method: '',
  status: '',
  tags: [],
  automationId: '',
  parameters: null,
  custom: [],
  ...d,
});

export const tooDeep = () => invalid(`A suite can be at most ${MAX_SUITE_DEPTH} levels deep.`);

export const list = (v: unknown): any[] =>
  Array.isArray(v) ? v : v === undefined || v === null || v === '' ? [] : [v];

export const isObject = (v: unknown): v is Record<string, any> => !!v && typeof v === 'object' && !Array.isArray(v);

/** Some tools export formatted text as HTML. Keep the words and the line breaks. */
export function plain(v: unknown): string {
  if (v === null || v === undefined || typeof v === 'object') return '';
  let s = String(v).replace(/\r\n?/g, '\n');
  // Each pattern below runs to the next ">". Without one it would search to the end of the text from every "<", so only
  // the part up to the last ">" is tested, and a tag that never ends is taken as one piece and put back.
  const upToLastTag = s.slice(0, s.lastIndexOf('>') + 1);
  if (/<(p|br|div|ol|ul|li|strong|em|b|i|span|table)(\s[^>]*)?\/?>/i.test(upToLastTag))
    s = s
      .replace(/<li(\s[^>]*)?(>?)/gi, (all: string, _attributes: string, end: string) => (end ? '- ' : all))
      .replace(/<br\s*\/?>|<\/(p|div|li|tr|h\d)>/gi, '\n')
      .replace(/<\/?[a-z][^>]*(>?)/gi, (all: string, end: string) => (end ? '' : all))
      .replace(/&nbsp;/g, ' ')
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&quot;/g, '"')
      .replace(/&#39;/g, "'")
      .replace(/&amp;/g, '&');
  return s.replace(/\n{3,}/g, '\n\n').trim();
}

export const words = (v: string) =>
  v
    .split(/[,;\n]/)
    .map((x) => x.trim().replace(/^#/, ''))
    .filter(Boolean);

export const withNotes = (description: string, notes: [string, string][]) =>
  [description, ...notes.filter(([, v]) => v).map(([k, v]) => `${k}: ${v}`)].filter(Boolean).join('\n\n');

export const suitePath = (v: string) =>
  v
    .split(/\s\/\s|>\s*/)
    .map((x) => x.trim())
    .filter(Boolean);

type Quote = 'none' | 'open' | 'closed' | 'broken';
/** Follows the quote around a step one line at a time. Text after the closing quote means it never closes. */
const readQuote = (q: Quote, line: string): Quote => {
  if (q === 'none' || q === 'broken') return q;
  if (q === 'closed') return line.trim() ? 'broken' : 'closed';
  // Doubled quotes stay as text: after the closing quote they still break it.
  const rest = line.replace(/""/g, 'xx'),
    end = rest.indexOf('"');
  return end < 0 ? 'open' : rest.slice(end + 1).trim() ? 'broken' : 'closed';
};

/**
 * Splits a cell that holds every step: `1. "Open the page"`, with nested steps indented or numbered 1.1.
 * Quotes around a step are the exporter's, and quotes inside are doubled.
 */
export function numbered(cell: string): { at: string; text: string }[] {
  const out: { at: string; text: string }[] = [],
    lines = cell.replace(/\r\n?/g, '\n').split('\n');
  let quote: Quote = 'none';
  const begin = (t: string) => (quote = t.startsWith('"') ? readQuote('open', t.slice(1)) : 'none');
  const parents: string[] = [];
  for (const line of lines) {
    // (?!\s) takes all the spaces at once: the dot stops at U+2028, and each space would be tried again.
    // Every nested step gets a copy of the number above it, so a number has ten parts of nine digits at most.
    const m =
      quote === 'open' || quote === 'broken'
        ? null
        : /^(\s*)(\d{1,9}(?:\.\d{1,9}){0,9})[.)](?:\s+(?!\s)|(?="))(.*)$/.exec(line);
    if (m) {
      const depth = (m[1].match(/\t/g) ?? []).length;
      const at = m[2].includes('.') || !depth ? m[2] : `${parents[depth - 1] ?? '0'}.${m[2]}`;
      parents[depth] = at;
      out.push({ at, text: m[3] });
      begin(m[3]);
    } else if (out.length) {
      out.at(-1)!.text += `\n${line}`;
      quote = readQuote(quote, line);
    } else if (line.trim()) {
      out.push({ at: '1', text: line });
      begin(line);
    }
  }
  return out
    .map((s) => ({
      at: s.at,
      text: (/^"[\s\S]*"\s*$/.test(s.text) ? s.text.trim().slice(1, -1).replace(/""/g, '"') : s.text).trim(),
    }))
    .filter((s) => s.text);
}

/** Steps, results and data from three cells, matched by number. */
export function zipSteps(actions: string, results: string, data = ''): Step[] {
  const [r, d] = [
    new Map(numbered(results).map((x) => [x.at, x.text])),
    new Map(numbered(data).map((x) => [x.at, x.text])),
  ];
  const steps = numbered(actions).map((a) => {
    const [expected, extra] = [r.get(a.at) ?? '', d.get(a.at)];
    r.delete(a.at);
    d.delete(a.at);
    return { action: extra ? `${a.text}\nData: ${extra}` : a.text, expected };
  });
  // A result for a step that is not there still says something about the case.
  for (const text of r.values()) steps.push({ action: '', expected: text });
  return steps;
}

// ---- parameters
const MAX_NAMES = 10,
  MAX_ROWS = 100;
/** The import leaves out anything over the limit, so one row too many is enough to say so. One list serves every case. */
const OVER: string[][] = Array.from({ length: MAX_ROWS + 1 }, () => []);
const tooMany = (names: string[]): Parameters => ({ names, rows: OVER });
function product(columns: { name: string; values: string[] }[]): Parameters | null {
  const c = columns.filter((x) => x.name && x.values.length);
  if (!c.length) return null;
  if (c.length > MAX_NAMES || c.reduce((n, x) => n * x.values.length, 1) > MAX_ROWS)
    return tooMany(c.map((x) => x.name));
  const rows = c.reduce<string[][]>((all, x) => all.flatMap((r) => x.values.map((v) => [...r, v])), [[]]);
  return { names: c.map((x) => x.name), rows };
}

/** Qase has written parameters as {"browser": ["chrome"]}, as a list of {title, values}, and grouped. */
export function readParameters(v: unknown): Parameters | null {
  if (typeof v === 'string') {
    if (!v.trim()) return null;
    try {
      return readParameters(JSON.parse(v));
    } catch {
      return null;
    }
  }
  if (isObject(v) && Array.isArray(v.names) && Array.isArray(v.rows))
    return { names: v.names.map(String), rows: v.rows.map((r: unknown) => list(r).map(String)) };
  const strings = (x: unknown) =>
    list(x)
      .filter((y) => typeof y !== 'object')
      .map(String);
  if (isObject(v)) return product(Object.entries(v).map(([name, values]) => ({ name, values: strings(values) })));
  if (!Array.isArray(v)) return null;
  let out: Parameters | null = null;
  for (const x of v.filter(isObject)) {
    const items = list(x.items ?? x.item ?? x)
      .filter(isObject)
      .map((i) => ({ name: String(i.title ?? i.name ?? ''), values: strings(i.values) }));
    if (items.length > 1 && (items.length > MAX_NAMES || items.some((i) => i.values.length > MAX_ROWS)))
      return tooMany(items.map((i) => i.name));
    // Values in a group belong together row by row. Separate parameters combine.
    const next: Parameters | null =
      items.length > 1
        ? {
            names: items.map((i) => i.name),
            rows: Array.from({ length: Math.max(...items.map((i) => i.values.length)) }, (_, r) =>
              items.map((i) => i.values[r] ?? ''),
            ),
          }
        : product(items);
    if (!next?.names.length) continue;
    if (out && (out.names.length + next.names.length > MAX_NAMES || out.rows.length * next.rows.length > MAX_ROWS))
      return tooMany([...out.names, ...next.names]);
    out = out
      ? { names: [...out.names, ...next.names], rows: out.rows.flatMap((a) => next.rows.map((b) => [...a, ...b])) }
      : next;
  }
  return out;
}
