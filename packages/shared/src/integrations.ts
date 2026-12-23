export const TRACKERS = ['github', 'gitlab', 'jira'] as const;
export type TrackerKind = (typeof TRACKERS)[number];
export const isTracker = (kind: string): kind is TrackerKind => (TRACKERS as readonly string[]).includes(kind);
export const ALERT_KINDS = ['slack', 'webhook'] as const;

/** What an alert can be about. `result.failed` is the only one QORE derives: it is a `result.recorded` with a failure. */
export const ALERT_EVENTS = [
  { group: 'Runs', key: 'run.created', label: 'A run starts' },
  { group: 'Runs', key: 'run.finished', label: 'A run finishes' },
  { group: 'Runs', key: 'run.imported', label: 'Automated results arrive in an open run' },
  { group: 'Runs', key: 'result.failed', label: 'A case fails' },
  { group: 'Runs', key: 'result.recorded', label: 'Any result is recorded' },
  { group: 'Defects', key: 'defect.created', label: 'A defect is logged' },
  { group: 'Defects', key: 'defect.moved', label: 'A defect changes status' },
  { group: 'Defects', key: 'defect.updated', label: 'A defect is edited' },
  { group: 'Test cases', key: 'case.created', label: 'A case is added' },
  { group: 'Test cases', key: 'case.updated', label: 'A case is edited' },
  { group: 'Test cases', key: 'case.deleted', label: 'A case is deleted' },
  { group: 'Discussion', key: 'comment.created', label: 'Someone comments' },
] as const;
export type AlertEvent = (typeof ALERT_EVENTS)[number]['key'];

/** Where a project's defects can be sent as issues. */
export interface IssueDestination {
  id: string;
  projectId: string;
  projectKey: string;
  connectionId: string;
  connectionName: string;
  kind: TrackerKind;
  /** owner/repository, group/project, or a Jira project key. */
  target: string;
  /** Jira only. */
  issueType: string;
  labels: string[];
  /** The defect status to set when the issue is closed or opened again. Null leaves the defect alone. */
  onDone: string | null;
  onReopen: string | null;
}
export interface IssueLink {
  /** Null once the connection is removed. The link stays, but its status no longer updates. */
  connectionId: string | null;
  kind: TrackerKind | null;
  connectionName: string | null;
  ref: string;
  url: string;
  title: string;
  state: 'creating' | 'open' | 'done';
  /** The status as the other service names it. */
  status: string;
  error: string | null;
  syncedAt: string | null;
}
export interface DefectIssue {
  link: IssueLink | null;
  destinations: Pick<IssueDestination, 'id' | 'kind' | 'target' | 'issueType' | 'connectionName'>[];
  /** Whether any tracker is connected, so an issue can be linked by its address. */
  connected: boolean;
}
export interface Alert {
  id: string;
  connectionId: string;
  connectionName: string;
  kind: string;
  projectId: string | null;
  projectKey: string | null;
  events: AlertEvent[];
  /** Leaves out finished runs in which nothing failed. */
  onlyFailures: boolean;
  enabled: boolean;
}
export type DeliveryStatus = 'waiting' | 'sent' | 'failed';
export interface Delivery {
  id: string;
  connectionName: string;
  kind: string;
  event: string;
  summary: string;
  status: DeliveryStatus;
  attempts: number;
  responseStatus: number | null;
  error: string | null;
  payload: AlertPayload;
  createdAt: string;
  sentAt: string | null;
  nextAt: string | null;
}
/** The body of a webhook. Adding a field is fine; renaming or removing one breaks people's receivers. */
export interface AlertPayload {
  event: string;
  at: string;
  workspace: string;
  project: string | null;
  actor: { id: string | null; name: string };
  summary: string;
  url: string;
  data: Record<string, unknown>;
}
