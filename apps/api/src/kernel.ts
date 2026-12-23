import type { Hono } from 'hono';
import { z } from 'zod';
import type { Database, Sql } from './db/database.ts';
import type { Permission, Role } from '@qore/shared/permissions';
import type { ConnectionKind, LiveEvent } from '@qore/shared/types';
import type { FileStore, SendMail } from './modules/files/services.ts';
import type { Client } from './throttle.ts';

export class ApiError extends Error {
  status: number;
  code: string;
  fields?: Record<string, string>;
  constructor(status: number, code: string, message: string, fields?: Record<string, string>) {
    super(message);
    this.status = status;
    this.code = code;
    this.fields = fields;
  }
}
export const notFound = (what: string) => new ApiError(404, 'not_found', `${what} was not found.`);
export const conflict = (message: string) => new ApiError(409, 'conflict', message);
export const invalid = (message: string, fields?: Record<string, string>) =>
  new ApiError(422, 'invalid', message, fields);

export interface Actor {
  userId: string | null;
  name: string;
  role: Role;
  /** The name of the API token that made the request. */
  via: string | null;
  token?: { id: string; madeBy: string | null };
}
/** The part of fetch that QORE uses. Bodies are strings. */
export type Fetch = (url: string, init?: RequestInit) => Promise<Response>;
export interface Env {
  db: Database;
  /** Encrypts stored integration credentials. */
  secret: string;
  /** Where links in messages point, without a trailing slash. */
  publicUrl: string;
  /** Use this for every outbound call. It refuses private addresses, and the preview and tests can replace it. */
  fetch: Fetch;
  secureCookies: boolean;
  allowSignup: boolean;
  /** Where people can get the source code of the version that is running. */
  sourceUrl?: string;
  /** Where attachments are kept. */
  files?: FileStore;
  /** Sends an email. Missing when the server has no SMTP set up. Never call it inside a transaction. */
  mail?: SendMail;
  /** Who is calling, to slow down guessing. */
  client?(request: Request): Client;
}
/** Everything a tenant endpoint gets. `sql` is already inside a transaction limited to the caller's workspace. */
export interface Ctx<P = any, Q = any, B = any> {
  sql: Sql;
  env: Env;
  workspaceId: string;
  actor: Actor;
  params: P;
  query: Q;
  body: B;
  request: Request;
  /** Records the change in the activity feed and, once committed, tells open screens and integrations about it. */
  record(e: {
    event: string;
    summary: string;
    type: string;
    ref?: string | null;
    projectId?: string | null;
    projectKey?: string;
    data?: Record<string, unknown>;
  }): Promise<void>;
  /** A fresh transaction, for a handler's second part (see `Endpoint.handle`). */
  again<T>(fn: (c: Ctx<P, Q, B>) => Promise<T>): Promise<T>;
}
/** A connection with its secrets readable. For calling the service only: never return one from an endpoint. */
export interface OpenConnection {
  id: string;
  kind: string;
  name: string;
  config: Record<string, string>;
  secrets: Record<string, string>;
}
/** A service people can connect in settings. The form, storage, encryption and permissions come with it. */
export interface ConnectionType extends ConnectionKind {
  /** Makes a cheap call with the saved credentials. Throws an Error whose message says what to fix. */
  test(env: Env, conn: OpenConnection): Promise<unknown>;
}
type Shape = z.ZodType | undefined;
type Out<T extends Shape> = T extends z.ZodType ? z.output<T> : undefined;
export interface Endpoint<P extends Shape = any, Q extends Shape = any, B extends Shape = any> {
  method: 'get' | 'post' | 'patch' | 'put' | 'delete';
  path: `/${string}`;
  tag: string;
  summary: string;
  perm: Permission;
  params?: P;
  query?: Q;
  body?: B;
  /** Set when the handler reads `request` itself, such as for a file upload. */
  rawBody?: string;
  /**
   * Runs in one transaction. Never call another server from it: that would hold a database connection while it waits.
   * Return a function instead. It runs after the commit, and what it returns is the answer. Use `c.again` to save more.
   */
  handle(c: Ctx<Out<P>, Out<Q>, Out<B>>): Promise<unknown>;
}
export const endpoint = <P extends Shape = undefined, Q extends Shape = undefined, B extends Shape = undefined>(
  e: Endpoint<P, Q, B>,
): Endpoint => e as Endpoint;

/** A feature adds endpoints, and may react to committed changes inside the same transaction (to queue a delivery, for example). */
export interface Module {
  name: string;
  endpoints: Endpoint[];
  /** Routes that need no sign-in, such as a share link or a webhook receiver. They must check their own token. */
  open?(app: Hono, env: Env): void;
  /** Services this feature can connect to. */
  connections?: ConnectionType[];
  onEvent?(c: Ctx, e: Parameters<Ctx['record']>[0]): Promise<void>;
  /** Background work, called every few seconds on every server, so claim rows with `for update skip locked`. */ tick?(
    env: Env,
  ): Promise<void>;
}

/** Every module, filled in by modules/index.ts. A module that needs the others reads this: importing the index would be a cycle. */
export const registry: Module[] = [];

export const LIVE_CHANNEL = 'qore_live';
export const live = (workspaceId: string, event: LiveEvent) => JSON.stringify({ w: workspaceId, ...event });

// ---- helpers shared by features
export const projectParams = z.object({ project: z.string().transform((s) => s.toUpperCase()) });
export const numberParams = projectParams.extend({ number: z.coerce.number().int().positive() });
export const text = (max: number) => z.string().trim().max(max);
export const title = z.string().trim().min(1, 'Enter a title.').max(300);
export async function findProject(c: Ctx, key: string) {
  const [p] = await c.sql(`select id, key, name, archived_at from projects where key = $1`, [key]);
  if (!p) throw notFound('That project');
  return p as { id: string; key: string; name: string; archived_at: string | null };
}
export async function writableProject(c: Ctx, key: string) {
  const p = await findProject(c, key);
  if (p.archived_at) throw conflict('This project is archived. Restore it to make changes.');
  return p;
}
export async function takeNumber(
  c: Ctx,
  projectId: string,
  kind: 'case' | 'run' | 'defect',
  count = 1,
): Promise<number> {
  const [r] = await c.sql(
    `update projects set next_${kind} = next_${kind} + $2 where id = $1 returning next_${kind} - $2 as n`,
    [projectId, count],
  );
  return r.n;
}
/** Whether this person, or this API token, made something. Two tokens can share a name, so a name proves nothing. */
export const madeIt = (a: Actor, by: string | null, tokenId: string | null) =>
  a.userId ? by === a.userId : !!a.token && tokenId === a.token.id;
/** SQL for a person as {id, name}, or null. */
export const person = (col: string) =>
  `(select jsonb_build_object('id', u.id, 'name', u.name) from users u where u.id = ${col})`;
/** SQL for the comment of a result or of a case in a run. Automated results share theirs, so it can be kept elsewhere. */
export const commentOf = (row: string) =>
  `coalesce((select m.body from result_messages m where m.workspace_id = ${row}.workspace_id and m.id = ${row}.message_id), ${row}.comment)`;
export async function checkMember(c: Ctx, id: string | null | undefined) {
  if (id && !(await c.sql(`select 1 from members where user_id = $1 and removed_at is null`, [id])).length)
    throw invalid('That person is not in this workspace.');
}
/** Builds `set a = $2, b = $3` from the keys that are present. Column names come from code, never from the request. */
export function patch(columns: Record<string, unknown>, first = 2) {
  const keys = Object.keys(columns).filter((k) => columns[k] !== undefined);
  return {
    set: [...keys.map((k, i) => `${k} = $${i + first}`), 'updated_at = now()'].join(', '),
    values: keys.map((k) => columns[k]),
    keys,
  };
}
/** A sentence a person can act on, from whatever a failed call threw. */
export function outboundProblem(e: unknown): string {
  const cause = (e as { cause?: any })?.cause ?? e;
  if (cause?.name === 'BlockedAddress') return cause.message;
  if ((e as Error)?.name === 'TimeoutError' || /TIMEOUT/.test(cause?.code ?? '')) return 'It took too long to answer.';
  if (cause?.code === 'ENOTFOUND') return 'That address does not exist.';
  if (cause?.code === 'ECONNREFUSED') return 'Nothing is listening at that address.';
  if (/CERT|SELF_SIGNED|UNABLE_TO_VERIFY/.test(cause?.code ?? '')) return 'Its security certificate is not trusted.';
  return 'It could not be reached.';
}
