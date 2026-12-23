import type { Counts, Person, ResultStatus, RunSummary, Severity } from './types.ts';

/** What a results report covers. Dates are days in the reader's time zone, both included. */
export interface ReportFilter {
  from: string;
  to: string;
  environment?: string;
  planId?: string;
  source?: 'manual' | 'ci';
}
export type ResultCounts = Record<ResultStatus, number>;
export interface ResultsReport {
  totals: ResultCounts & { total: number; runs: number; cases: number };
  days: ({ day: string; opened: number; closed: number } & ResultCounts)[];
  suites: ({ name: string } & ResultCounts)[];
  people: ({ person: Person | null; via: string | null } & ResultCounts)[];
  defects: { severity: Severity; open: number; closed: number }[];
  slowest: { number: number; title: string; seconds: number; runs: number }[];
  environments: string[];
}
export interface SavedReport {
  id: string;
  name: string;
  /** Days back from today, or null for the fixed dates in `filter`. */
  lastDays: number | null;
  filter: Partial<ReportFilter>;
  createdBy: Person | null;
}
export interface RunComparison {
  before: RunSummary;
  after: RunSummary;
  /** Cases in both runs whose result changed, and cases that failed in both. */
  cases: { number: number; variant: number; title: string; suite: string; before: string; after: string }[];
  onlyBefore: number;
  onlyAfter: number;
}
export interface RunShare {
  id: string;
  expiresAt: string | null;
  createdAt: string;
  createdBy: Person | null;
}
/** What someone with a share link sees. No comments, names or defect details. */
export interface SharedRun {
  project: string;
  number: number;
  name: string;
  environment: string;
  status: 'open' | 'finished';
  createdAt: string;
  finishedAt: string | null;
  counts: Counts;
  strip: string;
  cases: { number: number; title: string; suite: string; status: string }[];
}
