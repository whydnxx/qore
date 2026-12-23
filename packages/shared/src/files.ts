import type { Person } from './types.ts';

// ---- attachments
export const FILE_SUBJECTS = ['case', 'defect', 'result', 'comment'] as const;
export type FileSubject = (typeof FILE_SUBJECTS)[number];
export interface FileInfo {
  id: string;
  name: string;
  size: number;
  /** Worked out from the content, never from what the sender claimed. */
  type: string;
  by: Person | null;
  at: string;
  /** What the file is attached to. A defect also lists the files of the result it was logged from. */
  on: FileSubject | null;
}
export const MAX_FILES_PER_POST = 20;
export const fileSize = (n: number) =>
  n < 1000 ? `${n} B` : n < 1e6 ? `${Math.round(n / 1000)} KB` : `${(n / 1e6).toFixed(n < 1e7 ? 1 : 0)} MB`;

// ---- notifications
export const NOTIFICATION_KINDS = [
  { kind: 'assigned', label: 'Something is assigned to me', about: 'Defects, and cases in a run', email: true },
  { kind: 'mentioned', label: 'Someone mentions me', about: 'With @ and my name in a comment', email: true },
  {
    kind: 'commented',
    label: 'Someone comments on my work',
    about: 'Cases I wrote, runs I test in, defects I logged or fix, and discussions I joined',
    email: false,
  },
  { kind: 'moved', label: 'A defect of mine changes status', about: 'Defects I logged or fix', email: false },
  {
    kind: 'run_finished',
    label: 'A run of mine finishes',
    about: 'Runs I started or tested in, and runs of plans I own',
    email: true,
  },
  {
    kind: 'any_run_finished',
    label: 'Any other run finishes',
    about: 'Every project, including results sent from CI',
    app: false,
    email: false,
  },
] as const;
export type NotificationKind = (typeof NOTIFICATION_KINDS)[number]['kind'];
export type NotificationChoices = Record<NotificationKind, { app: boolean; email: boolean }>;
export const withDefaults = (saved: Partial<NotificationChoices> = {}): NotificationChoices =>
  Object.fromEntries(
    NOTIFICATION_KINDS.map((k) => [k.kind, saved[k.kind] ?? { app: !('app' in k), email: k.email }]),
  ) as NotificationChoices;

export interface Notification {
  id: number;
  kind: NotificationKind;
  /** Who did it, or the name of the API token that did. */
  actor: string;
  actorId: string | null;
  projectKey: string;
  subject: 'case' | 'run' | 'defect';
  number: number;
  title: string;
  /** Part of the comment, the new status, or the run's results. */
  excerpt: string;
  /** How many cases of a run are waiting for this person. */
  count: number;
  commentId: string | null;
  read: boolean;
  at: string;
}
export interface NotificationSettings {
  choices: NotificationChoices;
  /** Whether this server can send email. */
  email: boolean;
}
type Named = Pick<Notification, 'projectKey' | 'subject' | 'number'>;
export const subjectName = (n: Named) =>
  n.subject === 'case' ? `${n.projectKey}-${n.number}` : n.subject === 'run' ? `run ${n.number}` : `BUG-${n.number}`;
/** What happened, to follow the actor's name. The inbox and the email say the same thing. */
export function notificationText(n: Pick<Notification, 'kind' | 'count'> & Named): string {
  const it = subjectName(n);
  switch (n.kind) {
    case 'assigned':
      return n.subject === 'run'
        ? `gave you ${n.count === 1 ? '1 case' : `${n.count} cases`} to test in ${it}`
        : `assigned ${it} to you`;
    case 'mentioned':
      return `mentioned you on ${it}`;
    case 'commented':
      return `commented on ${it}`;
    case 'moved':
      return `changed the status of ${it}`;
    case 'run_finished':
    case 'any_run_finished':
      return `finished ${it}`;
  }
}
/** Inside a workspace: put "/w/<address>" in front. */
export const notificationPath = (n: Named & Pick<Notification, 'commentId'>) =>
  `/${n.projectKey}/${n.subject}s/${n.number}${n.commentId ? `?comment=${n.commentId}` : ''}`;

// ---- mentions
/** Splits a comment into plain text and the names of people it mentions, so they can be shown differently. */
export function splitMentions(body: string, names: string[]): { text: string; mention: boolean }[] {
  const out: { text: string; mention: boolean }[] = [],
    sorted = [...new Set(names)].sort((a, b) => b.length - a.length);
  let plain = '';
  for (let i = 0; i < body.length;) {
    const hit = mentionAt(body, i) && sorted.find((n) => startsWithName(body, i + 1, n));
    if (!hit) {
      plain += body[i++];
      continue;
    }
    if (plain) out.push({ text: plain, mention: false });
    plain = '';
    out.push({ text: body.slice(i, i + 1 + hit.length), mention: true });
    i += 1 + hit.length;
  }
  if (plain) out.push({ text: plain, mention: false });
  return out;
}
const wordy = /[\p{L}\p{N}_]/u;
/** An "@" that starts a mention, not one in the middle of an email address. */
export const mentionAt = (s: string, i: number) => s[i] === '@' && !(i > 0 && /[\p{L}\p{N}_.+-]/u.test(s[i - 1]));
export const startsWithName = (s: string, at: number, name: string) =>
  s.slice(at, at + name.length).toLowerCase() === name.toLowerCase() && !wordy.test(s[at + name.length] ?? '');
