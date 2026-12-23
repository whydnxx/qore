import type { Parameters } from './library.ts';
import type { FileInfo } from './files.ts';
import type { Role } from './permissions.ts';

export const RESULT_STATUSES = ['passed', 'failed', 'blocked', 'skipped'] as const;
export type ResultStatus = (typeof RESULT_STATUSES)[number];
export type RunCaseStatus = ResultStatus | 'untested';
export const PRIORITIES = ['high', 'medium', 'low'] as const;
export const SEVERITIES = ['critical', 'major', 'minor', 'trivial'] as const;
export const METHODS = ['manual', 'automated'] as const;
export const CASE_TYPES = [
  'functional',
  'smoke',
  'regression',
  'security',
  'usability',
  'performance',
  'acceptance',
  'other',
] as const;
export type Priority = (typeof PRIORITIES)[number];
export type Severity = (typeof SEVERITIES)[number];
export type Method = (typeof METHODS)[number];
export type CaseType = (typeof CASE_TYPES)[number];

export type StatusCategory = 'open' | 'active' | 'done';
export interface Workflow {
  statuses: { key: string; label: string; category: StatusCategory }[];
  transitions: Record<string, string[]>;
}
export type WorkflowEntity = 'case' | 'defect';

export interface Person {
  id: string;
  name: string;
}
export interface Step {
  action: string;
  expected: string;
  /** The id of a shared step. When read, `action` is its title and `steps` what is inside. */
  shared?: string;
  steps?: Step[];
}
export interface Counts {
  passed: number;
  failed: number;
  blocked: number;
  skipped: number;
  untested: number;
  total: number;
}

export interface Me {
  user: { id: string; name: string; email: string };
  workspaces: { id: string; slug: string; name: string; role: Role }[];
}
export interface Project {
  id: string;
  key: string;
  name: string;
  description: string;
  archivedAt: string | null;
  caseCount: number;
  openRuns: number;
  openDefects: number;
}
export interface Suite {
  id: string;
  parentId: string | null;
  name: string;
  position: number;
  caseCount: number;
}
export interface CaseSummary {
  id: string;
  number: number;
  suiteId: string | null;
  title: string;
  priority: Priority;
  severity: Severity;
  type: CaseType;
  method: Method;
  status: string;
  tags: string[];
  automationId: string | null;
  lastResult: RunCaseStatus;
  updatedAt: string;
}
export interface CaseDetail extends CaseSummary {
  description: string;
  preconditions: string;
  steps: Step[];
  parameters: Parameters;
  version: number;
  custom: Record<string, unknown>;
  suiteName: string | null;
  createdBy: Person | null;
  createdAt: string;
  history: { runNumber: number; status: ResultStatus; at: string }[];
}
export interface CaseVersion {
  version: number;
  changed: string[];
  by: Person | null;
  at: string;
  /** Left out of the list. */
  snapshot?: Record<string, unknown>;
}
export interface Plan {
  id: string;
  name: string;
  description: string;
  owner: Person | null;
  caseIds: string[];
  caseCount: number;
  latestRun: RunSummary | null;
  updatedAt: string;
}
export interface RunSummary {
  id: string;
  number: number;
  name: string;
  environment: string;
  status: 'open' | 'finished';
  source: 'manual' | 'ci';
  planId: string | null;
  createdBy: Person | null;
  createdAt: string;
  finishedAt: string | null;
  counts: Counts;
  /** One letter per case in order (p, f, b, s, u); groups are split by "|" where the suite changes. Draws the core strip. */
  strip: string;
}
export interface RunCase {
  id: string;
  caseId: string | null;
  number: number;
  /** Which set of parameter values this is, from 0. */
  variant: number;
  title: string;
  suite: string;
  status: RunCaseStatus;
  assignee: Person | null;
  priority: Priority;
  preconditions: string;
  steps: Step[];
  comment: string | null;
  by: Person | null;
  updatedAt: string | null;
  defects: number[];
}
export interface RunDetail extends RunSummary {
  description: string;
  cases: RunCase[];
}
export interface Result {
  id: string;
  status: ResultStatus;
  comment: string;
  durationMs: number | null;
  by: Person | null;
  via: string | null;
  at: string;
  files: FileInfo[];
}
export interface Defect {
  id: string;
  number: number;
  title: string;
  description: string;
  severity: Severity;
  status: string;
  assignee: Person | null;
  reporter: Person | null;
  caseNumber: number | null;
  caseTitle: string | null;
  runNumber: number | null;
  /** Which entry of the case in that run, when it has parameters. */
  runVariant: number | null;
  externalUrl: string | null;
  externalKey: string | null;
  createdAt: string;
  updatedAt: string;
}
export interface Comment {
  id: string;
  body: string;
  by: Person | null;
  at: string;
  editedAt: string | null;
  /** People named with @ in the body, with the name as it was written. */
  mentions: Person[];
  files: FileInfo[];
}
export interface Activity {
  id: number;
  actor: string;
  actorId: string | null;
  summary: string;
  subjectType: string;
  subjectRef: string | null;
  at: string;
}
export interface Member {
  id: string;
  name: string;
  email: string;
  role: Role;
  joinedAt: string;
}
export interface Invite {
  id: string;
  email: string;
  role: Role;
  expiresAt: string;
  /** Who sent it, or whose API token did. */
  by: { id: string; name: string } | null;
}
export interface ApiToken {
  id: string;
  name: string;
  prefix: string;
  role: Role;
  lastUsedAt: string | null;
  createdAt: string;
  by: { id: string; name: string } | null;
}
export interface Overview {
  latestRun: RunSummary | null;
  openDefects: number;
  caseCount: number;
  automated: number;
  suites: { name: string; counts: Counts }[];
  trend: { number: number; name: string; passRate: number; finished: number }[];
  failing: { number: number; title: string; failures: number; runs: number; strip: string }[];
}
/** Pushed over /events after a change is committed. Carries ids only; clients refetch what they show. */
export interface LiveEvent {
  type: string;
  projectKey?: string;
  ref?: string;
  actorId?: string | null;
}

/** A service a workspace connects to with its own credentials: an AI provider, GitHub, a webhook. */
export type ConnectionGroup = 'ai' | 'tools';
export interface ConnectionField {
  name: string;
  label: string;
  /** "secret" is encrypted, and never sent back. */
  type: 'text' | 'url' | 'secret' | 'select' | 'number';
  hint?: string;
  placeholder?: string;
  /** Filled in when the form opens. */
  value?: string;
  optional?: boolean;
  /** Left out for people who can't manage connections. */
  adminOnly?: boolean;
  options?: { value: string; label: string }[];
}
export interface ConnectionKind {
  kind: string;
  group: ConnectionGroup;
  label: string;
  about: string;
  fields: ConnectionField[];
}
export interface Connection {
  id: string;
  kind: string;
  name: string;
  config: Record<string, string>;
  /** Names of the secret fields that have a value. */
  secrets: string[];
  lastError: string | null;
  checkedAt: string | null;
  createdAt: string;
}
