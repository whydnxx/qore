import type { Counts, Person, ResultStatus } from './types.ts';

export const REPORT_FORMATS = ['auto', 'junit', 'playwright', 'cypress'] as const;
export type ReportFormat = (typeof REPORT_FORMATS)[number];
export const PIPELINE_PROVIDERS = ['github', 'gitlab'] as const;
export type PipelineProvider = (typeof PIPELINE_PROVIDERS)[number];
export const PIPELINE_STATUSES = ['starting', 'queued', 'running', 'passed', 'failed', 'cancelled', 'error'] as const;
/** "failed" is the pipeline's own result. "error" means QORE could not start it or lost track of it. */
export type PipelineStatus = (typeof PIPELINE_STATUSES)[number];
export const isActive = (s: PipelineStatus) => s === 'starting' || s === 'queued' || s === 'running';
/** What a pipeline is given when the form's "pass the run number as" field is left alone. */
export const RUN_INPUT = 'qore_run';

export interface Pipeline {
  id: string;
  name: string;
  provider: PipelineProvider;
  /** Null once the connection is deleted. The pipeline can't start until someone picks another. */
  connectionId: string | null;
  connectionName: string | null;
  repository: string;
  /** The workflow's file name. GitHub only. */
  workflow: string;
  ref: string;
  runInput: string;
  inputs: Record<string, string>;
  environment: string;
  last: PipelineRun | null;
}
export interface PipelineRun {
  id: string;
  pipelineId: string | null;
  name: string;
  provider: PipelineProvider;
  runNumber: number;
  status: PipelineStatus;
  ref: string;
  url: string | null;
  error: string | null;
  by: Person | null;
  createdAt: string;
  finishedAt: string | null;
}
export interface PipelineOptions {
  defaultBranch: string;
  branches: string[];
  workflows: { file: string; name: string }[];
}
export interface UnmatchedTest {
  id: string;
  name: string;
  title: string;
  file: string;
  status: ResultStatus;
  message: string;
  /** Results waiting to be added to their runs once this test has a case. */
  waiting: number;
  lastRun: number | null;
  lastSeen: string;
  ignored: boolean;
}
export interface FlakyTest {
  number: number;
  title: string;
  test: string;
  /** Oldest first, one letter per result, as the core strip draws them. */
  strip: string;
  retried: number;
  flips: number;
  runs: number;
}
export interface AutomationOverview {
  cases: number;
  automated: number;
  linked: number;
  unmatched: number;
  suites: { name: string; cases: number; automated: number }[];
  flaky: FlakyTest[];
  /** Automated cases that no report has mentioned for 30 days. */
  silent: { number: number; title: string; lastAt: string | null }[];
  silentCount: number;
  /** Durations are for the most recent result of each test. */
  slow: { number: number; title: string; durationMs: number }[];
}
export interface AutomatedResult {
  test: string;
  status: ResultStatus;
  flaky: boolean;
  durationMs: number | null;
  message: string;
  runNumber: number;
  at: string;
}
export interface CaseAutomation {
  automationId: string | null;
  tests: { id: string; name: string }[];
  recent: AutomatedResult[];
  flaky: FlakyTest[];
}
export interface ImportSummary {
  run: { number: number; name: string; counts: Counts };
  results: number;
  casesCreated: number;
  unmatched: number;
}
