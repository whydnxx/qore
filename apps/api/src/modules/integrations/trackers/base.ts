import { ServiceError, type Answer } from '../http.ts';

export interface Issue {
  /** How people refer to it, and enough to find it again: owner/repo#12, group/project#12 or ABC-12. */
  ref: string;
  url: string;
  title: string;
  state: 'open' | 'done';
  status: string;
}

export interface IssueDraft {
  title: string;
  description: string;
  steps: { action: string; expected: string }[];
  /** Plain lines under the text, with an address each. */
  links: { label: string; url: string }[];
  labels: string[];
  issueType: string;
}

export interface Tracker {
  service: string;
  /** A cheap call that proves the address and token are right. */
  check(): Promise<void>;
  /** Places an issue can go, for a picker. */
  targets(search: string): Promise<{ value: string; label: string }[]>;
  issueTypes(target: string): Promise<string[]>;
  /** The target's proper spelling. Throws when it is missing or takes no issues. */
  checkTarget(target: string): Promise<string>;
  create(target: string, draft: IssueDraft): Promise<Issue>;
  get(ref: string): Promise<Issue>;
  /** Understands an address, or a short form such as "#12" within `target`. */
  parse(text: string, target?: string): string | null;
}

/** Calls one connection's API. `path` starts with a slash and is relative to the API's own address. */
export type Api = <T = any>(method: string, path: string, body?: unknown) => Promise<Answer<T>>;

export interface GitConnection {
  kind: 'github' | 'gitlab';
  /** Handles the address, token, redirects and errors. Throws a ServiceError that is fit to show. */
  api: Api;
  /** Repositories the token can see, most recently active first. */
  repositories(search?: string): Promise<{ value: string; label: string }[]>;
  branches(repository: string, search?: string): Promise<string[]>;
}

export const trim = (s: string) => s.replace(/\/+$/, '');

/** An address from another server ends up in a link, so a "javascript:" one must never get through. */
export function webAddress(service: string, url: unknown): string {
  if (typeof url === 'string' && URL.canParse(url) && /^https?:$/.test(new URL(url).protocol)) return url;
  throw new ServiceError(`${service} did not say where the issue is. Check the connection's address.`);
}

/** The path below `base` when `text` is an address on the same server, or null. */
export function pathUnder(base: string, text: string): string | null {
  if (!URL.canParse(text)) return null;
  const u = new URL(text),
    b = new URL(base),
    prefix = trim(b.pathname);
  if (u.host !== b.host || !u.pathname.startsWith(`${prefix}/`)) return null;
  try {
    return decodeURIComponent(u.pathname.slice(prefix.length + 1));
  } catch {
    return null;
  }
}

export const split = (ref: string) => {
  const at = ref.lastIndexOf('#');
  return { target: ref.slice(0, at), number: ref.slice(at + 1) };
};

export const shortRef = (text: string, target?: string) => {
  const n = /^#?(\d+)$/.exec(text)?.[1];
  return n && target ? `${target}#${n}` : null;
};

export function markdown(d: IssueDraft): string {
  const parts = [d.description];
  if (d.steps.length)
    parts.push(
      `### Steps\n\n${d.steps.map((s, i) => `${i + 1}. ${s.action}${s.expected ? `\n   Expected: ${s.expected}` : ''}`).join('\n')}`,
    );
  if (d.links.length)
    parts.push(`---\n${d.links.map((l) => `[${l.label.replace(/[[\]]/g, '')}](${l.url})`).join(' · ')}`);
  return parts.filter(Boolean).join('\n\n').slice(0, 60_000);
}

/** Jira's version 2 API takes its own markup, where "#" starts a numbered list and "h3." a heading. */
export function wiki(d: IssueDraft): string {
  const links = d.links.map((l) => `[${l.label.replace(/[[\]|]/g, '')}|${l.url}]`).join(' - '),
    parts = [d.description.slice(0, 22_000)];
  if (d.steps.length)
    parts.push(
      `h3. Steps\n${d.steps.map((s) => `# ${s.action.replace(/\n+/g, ' ')}${s.expected ? `\n#* Expected: ${s.expected.replace(/\n+/g, ' ')}` : ''}`).join('\n')}`.slice(
        0,
        8000,
      ),
    );
  // Jira refuses more than 32,767 characters, hence the limits above.
  return [...parts, links && `----\n${links}`].filter(Boolean).join('\n\n');
}
