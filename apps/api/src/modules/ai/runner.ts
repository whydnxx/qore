import { inWorkspace } from '../../db/database.ts';
import { ApiError, invalid, notFound, type Ctx, type Env, type OpenConnection } from '../../kernel.ts';
import { noteConnection, openConnection } from '../connections.ts';
import { aiKinds, answerSchema, providerOf, readAnswer } from './providers/index.ts';
import { prompts, type Task } from './tasks.ts';
import type { AiSettings } from '@qore/shared/ai';
import { AiError, CUT } from './providers/base.ts';

const TIME_LIMIT = 10 * 60_000;

const AT_ONCE = 3;

const requestCols = `id, kind, status, result, error, input_tokens as "inputTokens", output_tokens as "outputTokens", created_at as "createdAt"`;

/** Requests this process is working on, so stopping one also stops the spending. */
export const running = new Map<string, AbortController>();

export const STOPPED = new Error('stopped');

export async function settings(c: Ctx): Promise<AiSettings> {
  const [s] = await c.sql(
    `select enabled, connection_id as "connectionId", model, language, monthly_token_limit as "monthlyTokenLimit" from ai_settings`,
  );
  if (!s) return { enabled: true, connectionId: null, model: null, language: '', monthlyTokenLimit: null };
  return {
    ...(s as AiSettings),
    // A model belongs to its connection, so it goes when the connection does.
    model: s.connectionId ? s.model : null,
    monthlyTokenLimit: s.monthlyTokenLimit === null ? null : Number(s.monthlyTokenLimit),
  };
}

export const monthTokens = async (c: Ctx) =>
  Number(
    (
      await c.sql(
        `select coalesce(sum(input_tokens::bigint + output_tokens), 0)::text as n from ai_requests where created_at >= date_trunc('month', now() at time zone 'utc') at time zone 'utc'`,
      )
    )[0].n,
  );

export async function aiConnection(c: Ctx, id: string) {
  const conn = await openConnection(c.sql, c.env, id);
  if (!aiKinds.includes(conn.kind)) throw invalid('That connection is not an AI service.');
  return conn;
}

/**
 * Starts a request and answers at once with its id. A model can take minutes, which is longer than many proxies keep a
 * request open and longer than a phone stays awake, so the app asks for the result until it is there.
 */
export async function start(c: Ctx, projectId: string, make: () => Task | Promise<Task>) {
  const s = await settings(c);
  if (!s.enabled) throw new ApiError(403, 'ai_off', 'AI is turned off in this workspace.');
  if (!s.connectionId || !s.model)
    throw new ApiError(409, 'ai_not_ready', 'No AI model is chosen yet. An admin can choose one in Settings, AI.');
  if (s.monthlyTokenLimit !== null && (await monthTokens(c)) >= s.monthlyTokenLimit)
    throw new ApiError(
      429,
      'ai_limit',
      'This workspace has used its AI tokens for the month. An admin can raise the limit in Settings, AI.',
    );
  const [{ n }] = await c.sql(
    `select count(*)::int as n from ai_requests where status = 'running' and created_by is not distinct from $1 and token_id is not distinct from $2`,
    [c.actor.userId, c.actor.token?.id ?? null],
  );
  if (n >= AT_ONCE) throw new ApiError(429, 'slow_down', 'Wait for your other AI requests to finish, then try again.');
  const t = await make(),
    conn = await aiConnection(c, s.connectionId);
  const [row] = await c.sql(
    `insert into ai_requests (workspace_id, project_id, kind, subject, service, model, created_by, via, token_id) values ($1,$2,$3,$4,$5,$6,$7,$8,$9) returning ${requestCols}`,
    [c.workspaceId, projectId, t.kind, t.subject, conn.name, s.model, c.actor.userId, c.actor.via, c.actor.token?.id],
  );
  return async () => {
    void work(c.env, c.workspaceId, row.id, conn, s.model!, t, s.language);
    return row;
  };
}

async function work(
  env: Env,
  workspaceId: string,
  id: string,
  conn: OpenConnection,
  model: string,
  t: Task,
  language: string,
) {
  const stop = new AbortController(),
    timer = setTimeout(
      () => stop.abort(new AiError('The model took longer than ten minutes. Try again with less text.')),
      TIME_LIMIT,
    );
  running.set(id, stop);
  const usage = { input: 0, output: 0 };
  let estimate = 0,
    result: unknown = null,
    error: string | null = null,
    refused = false;
  try {
    const ask = prompts(t, language);
    estimate = Math.ceil((ask.system.length + ask.prompt.length) / 4);
    const answer = await providerOf(conn).ask(env, conn, {
      model,
      ...ask,
      schema: answerSchema(t.answer),
      signal: stop.signal,
      usage,
    });
    result = t.finish(readAnswer(t.answer, answer));
  } catch (e) {
    // Most services report usage only at the end, so a request that was cut short counts at least its prompt.
    if (stop.signal.aborted || (e instanceof AiError && e.message === CUT)) usage.input ||= estimate;
    if (e instanceof AiError) {
      refused = e.refused;
      error = e.message;
    } else if (e === STOPPED) error = null;
    else {
      console.error('AI request:', e);
      error = 'Something went wrong on our side. Try again.';
    }
  }
  clearTimeout(timer);
  running.delete(id);
  await inWorkspace(env.db, workspaceId, async (sql) => {
    // Someone may have stopped it from another server. The tokens still count.
    await sql(
      `update ai_requests set input_tokens = $2, output_tokens = $3, finished_at = now(),
         status = case when status = 'running' then $4 else status end,
         result = case when status = 'running' then $5::jsonb end,
         error = case when status = 'running' then $6 else error end where id = $1`,
      [
        id,
        usage.input,
        usage.output,
        result ? 'done' : error ? 'failed' : 'stopped',
        result ? JSON.stringify(result) : null,
        error,
      ],
    );
    if (result || refused) await noteConnection(sql, conn.id, refused ? error : null);
  }).catch((e) => console.error('AI request could not be saved:', e));
}

/** A request is private to whoever made it: its result can hold text they have not decided to share. */
export async function own(c: Ctx) {
  const [r] = await c.sql(
    `select ${requestCols} from ai_requests where id = $1 and created_by is not distinct from $2 and token_id is not distinct from $3`,
    [c.params.id, c.actor.userId, c.actor.token?.id ?? null],
  );
  if (!r) throw notFound('That AI request');
  return r;
}
