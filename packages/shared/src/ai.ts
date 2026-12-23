import type { CaseType, Person, Priority, Severity, Step } from './types.ts';

export const AI_KINDS = {
  cases: 'Draft cases',
  improve: 'Improve a case',
  coverage: 'Check a suite',
  failure: 'Explain a failure',
  summary: 'Summarise a run',
} as const;
export type AiKind = keyof typeof AI_KINDS;

/** What everyone may know: whether AI can be used here, and which service their text goes to. */
export interface AiStatus {
  enabled: boolean;
  ready: boolean;
  service: string | null;
  model: string | null;
}
export interface AiSettings {
  enabled: boolean;
  connectionId: string | null;
  model: string | null;
  /** Empty means: write in the language of what was given. */
  language: string;
  monthlyTokenLimit: number | null;
}
export interface AiModel {
  id: string;
  label: string;
}
export interface AiModels {
  models: AiModel[];
  suggested: string | null;
}
export interface AiRequest<T = unknown> {
  id: string;
  kind: AiKind;
  status: 'running' | 'done' | 'failed' | 'stopped';
  result: T | null;
  error: string | null;
  inputTokens: number;
  outputTokens: number;
  createdAt: string;
}
export interface AiUsage {
  days: number;
  requests: number;
  inputTokens: number;
  outputTokens: number;
  /** Tokens since the first of the month (UTC), which is what the monthly limit counts. */
  monthTokens: number;
  byKind: { kind: AiKind; requests: number; tokens: number }[];
  byPerson: { name: string; requests: number; tokens: number }[];
  recent: {
    id: string;
    kind: AiKind;
    status: AiRequest['status'];
    subject: string;
    by: Person | null;
    via: string | null;
    service: string;
    model: string;
    inputTokens: number;
    outputTokens: number;
    error: string | null;
    at: string;
  }[];
}

export interface DraftCase {
  title: string;
  description: string;
  preconditions: string;
  steps: Step[];
  priority: Priority;
  severity: Severity;
  type: CaseType;
  tags: string[];
  /** Why this case is worth having. Shown to the reviewer, not saved. */
  why: string;
}
export interface CasesResult {
  cases: DraftCase[];
  /** What the source leaves open, so the reviewer can ask instead of guessing. */
  questions: string[];
}
export interface ImproveResult {
  title: string;
  description: string;
  preconditions: string;
  steps: Step[];
  changes: string[];
}
export interface CoverageResult {
  gaps: DraftCase[];
  duplicates: { cases: { number: number; title: string }[]; why: string }[];
  checked: number;
  total: number;
}
export const CAUSES = ['product', 'test', 'environment', 'unclear'] as const;
export interface FailureResult {
  cause: (typeof CAUSES)[number];
  explanation: string;
  evidence: string[];
  checks: string[];
  defect: { title: string; description: string; severity: Severity };
  related: { number: number; title: string }[];
}
export const ADVICE = ['ready', 'caution', 'not_ready'] as const;
export interface SummaryResult {
  advice: (typeof ADVICE)[number];
  summary: string;
  risks: string[];
  next: string[];
}
