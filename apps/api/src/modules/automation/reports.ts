import { XMLParser } from 'fast-xml-parser';
import { invalid } from '../../kernel.ts';
import type { ReportFormat } from '@qore/shared/automation';
import type { ResultStatus } from '@qore/shared/types';

/** One test from a report, whatever wrote it. */
export interface ReportedTest {
  /** The title with the titles of the groups around it. */
  title: string;
  /** The spec file or class. Part of the test's name, so it must be the same on every machine. */
  file: string;
  /** A browser or device, when the same test runs on several. */
  variant?: string;
  status: ResultStatus;
  message: string;
  durationMs: number | null;
  /** Passed, but only after a retry. */
  flaky?: boolean;
  /** Text that may name cases, such as "SHOP-12", beyond the title. */
  refs?: string[];
}
/** What a case's "automated test name" holds. JUnit and JSON reports of one Playwright test give the same name. */
export const testName = (t: Pick<ReportedTest, 'file' | 'title'>) =>
  whole((t.file ? `${t.file} > ${t.title}` : t.title).slice(0, 500));

// Cutting a text can split an emoji in two, and Postgres refuses half of one in JSON.
const whole = (s: string) => s.replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, '');
// Test runners colour their messages for a terminal, and Postgres can't store a NUL.
const plain = (s: unknown, max = 5000) =>
  whole(
    String(s ?? '')
      .replace(/\u001b\[[0-9;]*[A-Za-z]/g, '')
      .replaceAll('\u0000', '')
      .trim()
      .slice(0, max),
  );
const ms = (n: unknown) => {
  const v = Math.round(Number(n));
  return n !== undefined && n !== null && Number.isFinite(v) && v >= 0 ? Math.min(v, 2_147_483_647) : null;
};
const list = (x: any): any[] => (Array.isArray(x) ? x : []);
/** A report can say "constructor", which every object has. */
const own = <T>(o: Record<string, T>, k: unknown) => (Object.hasOwn(o, String(k)) ? o[String(k)] : undefined);

const MAX_TESTS = 10_000;
const tooManyTests = () => invalid('A report can hold up to 10,000 tests. Split it into several.');

export function cleanTest(t: ReportedTest): ReportedTest {
  return {
    ...t,
    title: plain(t.title, 400) || 'Unnamed test',
    file: plain(t.file, 300),
    variant: plain(t.variant, 100) || undefined,
    message: plain(t.message),
    durationMs: ms(t.durationMs),
  };
}

function junit(xml: string): ReportedTest[] {
  // Entities declared in the file could expand to gigabytes.
  if (/<!DOCTYPE|<!ENTITY/i.test(xml)) throw invalid('The report must not contain a DOCTYPE.');
  let doc: any;
  try {
    doc = new XMLParser({
      ignoreAttributes: false,
      attributeNamePrefix: '@',
      isArray: (n) => ['testsuite', 'testcase', 'property'].includes(n),
      parseTagValue: false,
      parseAttributeValue: false,
    }).parse(xml, true);
  } catch {
    throw invalid('That file is not valid XML.');
  }
  if (doc.testsuites === undefined && !doc.testsuite)
    throw invalid('That file is not a JUnit report: it has no <testsuites> or <testsuite>.');
  const out: ReportedTest[] = [];
  const said = (x: any) => {
    const one = Array.isArray(x) ? x[0] : x;
    return typeof one === 'string' ? one : [one?.['@message'], one?.['#text']].filter(Boolean).join('\n');
  };
  const walk = (s: any) => {
    for (const t of s.testcase ?? []) {
      const bad = t.failure ?? t.error,
        // Maven writes these when a test passed on a later attempt.
        retried = bad === undefined ? (t.flakyFailure ?? t.flakyError) : undefined,
        seconds = parseFloat(t['@time']);
      out.push({
        title: t['@name'] ?? '',
        file: t['@classname'] ?? '',
        status: bad !== undefined ? 'failed' : t.skipped !== undefined ? 'skipped' : 'passed',
        message: said(bad ?? retried ?? t.skipped ?? ''),
        durationMs: Number.isFinite(seconds) ? seconds * 1000 : null,
        flaky: retried !== undefined,
        refs: list(t.properties?.property)
          .filter((p) => p['@name'] === 'qore')
          .map((p) => String(p['@value'] ?? p['#text'] ?? '')),
      });
    }
    for (const n of s.testsuite ?? []) walk(n);
  };
  walk(doc.testsuites || {});
  walk(doc);
  return out;
}

const PLAYWRIGHT: Record<string, ResultStatus> = {
  expected: 'passed',
  flaky: 'passed',
  unexpected: 'failed',
  skipped: 'skipped',
};
function playwright(report: any): ReportedTest[] {
  const out: ReportedTest[] = [];
  // The titles of the groups are repeated in every test, and tags in every browser, so they are cut before that.
  const join = (above: string | null, title: unknown) =>
      (above === null ? String(title ?? '') : `${above} › ${title ?? ''}`).slice(0, 2000),
    short = (l: unknown[]) => l.slice(0, 50).map((x) => String(x).slice(0, 300));
  const walk = (s: any, file: string, above: string | null, depth = 0) => {
    if (depth > 100) throw invalid('The groups in this report are nested too deeply.');
    for (const spec of list(s.specs)) {
      const title = join(above, spec.title),
        tags = short(list(spec.tags));
      for (const t of list(spec.tests)) {
        if (out.length >= MAX_TESTS) throw tooManyTests();
        const tries = list(t.results),
          bad = tries.find((r) => r.error || r.errors?.length),
          e = bad?.error ?? bad?.errors?.[0],
          status = own(PLAYWRIGHT, t.status) ?? 'failed';
        out.push({
          title,
          file,
          variant: t.projectName,
          status,
          // A test marked test.fail() passes by failing, so its error is not news.
          message: status === 'failed' || t.status === 'flaky' ? (e?.stack ?? e?.message ?? e?.value ?? '') : '',
          durationMs: tries.length ? tries.at(-1).duration : null,
          flaky: t.status === 'flaky',
          refs: [
            ...tags,
            ...short(
              list(t.annotations)
                .filter((a) => a.type === 'qore')
                .map((a) => a.description ?? ''),
            ),
          ],
        });
      }
    }
    for (const n of list(s.suites)) walk(n, file, join(above, n.title), depth + 1);
  };
  for (const s of report.suites) walk(s, String(s.title ?? s.file ?? '').slice(0, 2000), null);
  // A syntax error in a spec stops its tests from being listed at all, which must not look like success.
  if (!out.length && report.errors?.length)
    throw invalid(`Playwright could not load the tests: ${plain(report.errors[0].message, 300)}`);
  return out;
}

const problem = (e: any) => e?.stack ?? e?.estack ?? e?.message ?? '';
/**
 * Cypress runs on Mocha, and its results come in three shapes. All of them give the same name, without the file:
 * Mocha writes that as a path on the machine that ran the tests.
 */
function mocha(report: any): ReportedTest[] {
  if (Array.isArray(report.runs))
    return report.runs.flatMap((r: any) =>
      list(r.tests).map((t) => ({
        title: list(t.title).join(' '),
        file: '',
        status: own(MOCHA, t.state) ?? 'failed',
        message: t.displayError ?? '',
        durationMs: t.duration ?? null,
        flaky: t.state === 'passed' && list(t.attempts).length > 1,
      })),
    );
  if (Array.isArray(report.results)) {
    const out: ReportedTest[] = [];
    const walk = (s: any) => {
      for (const t of list(s.tests))
        out.push({
          title: t.fullTitle ?? t.title,
          file: '',
          status: t.fail ? 'failed' : t.pass ? 'passed' : 'skipped',
          message: problem(t.err),
          durationMs: t.duration ?? null,
        });
      list(s.suites).forEach(walk);
    };
    report.results.forEach(walk);
    return out;
  }
  const skipped = new Set(list(report.pending).map((t) => t.fullTitle)),
    failed = new Set(list(report.failures).map((t) => t.fullTitle));
  return list(report.tests).map((t) => ({
    title: t.fullTitle ?? t.title,
    file: '',
    status: failed.has(t.fullTitle) ? 'failed' : skipped.has(t.fullTitle) ? 'skipped' : 'passed',
    message: problem(t.err),
    durationMs: t.duration ?? null,
    flaky: !failed.has(t.fullTitle) && t.currentRetry > 0,
  }));
}
const MOCHA: Record<string, ResultStatus> = {
  passed: 'passed',
  failed: 'failed',
  pending: 'skipped',
  skipped: 'skipped',
};

export function parseReport(source: string, format: ReportFormat = 'auto'): ReportedTest[] {
  const text = source.replace(/^\uFEFF/, '').trim();
  if (!text) throw invalid('The report is empty.');
  let out: ReportedTest[];
  if (format === 'junit' || (format === 'auto' && text.startsWith('<'))) out = junit(text);
  else {
    let doc: any;
    try {
      doc = JSON.parse(text);
    } catch {
      throw invalid(
        format === 'auto' ? 'That file is not a report QORE can read. Send XML or JSON.' : 'That file is not JSON.',
      );
    }
    const isPlaywright = Array.isArray(doc?.suites),
      isMocha = Array.isArray(doc?.runs) || Array.isArray(doc?.tests) || Array.isArray(doc?.results);
    if (isPlaywright && format !== 'cypress') out = playwright(doc);
    else if (isMocha && format !== 'playwright') out = mocha(doc);
    else
      throw invalid(
        format === 'auto'
          ? 'QORE does not know this JSON. Send a Playwright, Cypress or Mocha JSON report, or a JUnit XML report.'
          : `That file is not a ${format === 'playwright' ? 'Playwright' : 'Cypress or Mocha'} JSON report.`,
      );
  }
  if (!out.length) throw invalid('The report has no tests in it.');
  if (out.length > MAX_TESTS) throw tooManyTests();
  return out.map(cleanTest);
}
