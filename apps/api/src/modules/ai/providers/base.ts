import type { Env, OpenConnection } from '../../../kernel.ts';
import type { AiModel } from '@qore/shared/ai';
import { outboundProblem } from '../../../kernel.ts';

/**
 * One way to ask any model for an answer in a fixed shape. The services differ in address, headers, event names and how
 * they take a schema, and all of that stays in this file. They are called over plain HTTP rather than through each
 * vendor's SDK so every call goes through `env.fetch`, and one set of rules covers retries, errors and stopping.
 */
export interface Ask {
  model: string;
  system: string;
  prompt: string;
  /** JSON Schema of the answer. */
  schema: Record<string, unknown>;
  signal?: AbortSignal;
  /** Filled in as the service reports it, so what a stopped request used still counts. */
  usage: Usage;
}

export interface Usage {
  input: number;
  output: number;
}

export interface Answer {
  text: string;
  usage: Usage;
}

/** Its message is shown to people. `refused` means the credentials themselves were turned down. */
export class AiError extends Error {
  usage: Usage;
  refused: boolean;
  status: number;
  constructor(message: string, { usage = { input: 0, output: 0 }, refused = false, status = 0 } = {}) {
    super(message);
    this.usage = usage;
    this.refused = refused;
    this.status = status;
  }
}

export interface Provider {
  /** Tried in order when suggesting a model from the service's own list. */
  suggested: string[];
  models(env: Env, conn: OpenConnection): Promise<AiModel[]>;
  ask(env: Env, conn: OpenConnection, ask: Ask): Promise<Answer>;
}

/** The longest line of a stream. An answer comes in many short ones. */
const MAX_LINE = 1024 * 1024;

export const TOO_LONG = 'The answer was too long to finish. Give it less to work with, or choose another model.';

export const DECLINED = 'The model declined to answer this. Change the text, or choose another model.';

export const CUT = 'The answer stopped before it was finished. Try again.';

async function problem(r: Response): Promise<AiError> {
  const body: any = await r.json().catch(() => null);
  // Gemini and some gateways wrap the error in a list.
  const e = (Array.isArray(body) ? body[0] : body)?.error,
    raw = typeof e === 'string' ? e : e?.message,
    said = typeof raw === 'string' && raw ? ` It said: ${raw.slice(0, 300)}` : '';
  const s = r.status,
    refused = s === 401 || s === 403 || (s === 400 && /api.?key/i.test(said));
  // A refused key is never quoted back: some services repeat part of it.
  const message = refused
    ? 'The service refused the API key. Check the key and what it is allowed to do.'
    : s === 402
      ? 'The account with this service has run out of credit.'
      : s === 404
        ? `The service has no such address or model.${said}`
        : s === 413
          ? 'That is too much text for this model. Give it less to work with.'
          : s === 429
            ? `The service is limiting requests, or the account is out of quota. Try again in a minute.${said}`
            : s >= 500
              ? 'The service is having trouble. Try again in a few minutes.'
              : `The service did not accept the request.${said}`;
  return new AiError(message, { refused, status: s });
}

const pause = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((done, fail) => {
    const stop = () => {
      clearTimeout(t);
      fail(signal!.reason);
    };
    const t = setTimeout(() => {
      signal?.removeEventListener('abort', stop);
      done();
    }, ms);
    if (signal?.aborted) stop();
    else signal?.addEventListener('abort', stop, { once: true });
  });

/** Sends one request, and tries again when the service says it is busy. */
async function call(env: Env, url: string, init: RequestInit): Promise<Response> {
  const signal = init.signal ?? undefined;
  for (let n = 0; ; n++) {
    let r: Response;
    try {
      r = await env.fetch(url, init);
    } catch (e) {
      if (signal?.aborted) throw signal.reason;
      throw new AiError(outboundProblem(e));
    }
    if (r.ok) return r;
    const wait = Number(r.headers.get('retry-after') ?? 2 ** n);
    if (n < 2 && (r.status === 429 || r.status >= 500) && wait <= 20) {
      await r.body?.cancel();
      await pause(wait * 1000, signal);
      continue;
    }
    throw await problem(r);
  }
}

export const get = async (env: Env, url: string, headers: Record<string, string>) => {
  const r = await call(env, url, { headers, signal: AbortSignal.timeout(30_000) });
  const body: any = await r.json().catch(() => null);
  if (!body || typeof body !== 'object') throw new AiError('That address answered, but not like an AI service.');
  return body;
};

/**
 * Answers are streamed although nobody watches them arrive: a model can think for minutes, and the events keep the
 * connection from being closed as idle.
 */
export async function* stream(
  env: Env,
  url: string,
  headers: Record<string, string>,
  body: unknown,
  signal?: AbortSignal,
) {
  const r = await call(env, url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body),
    signal,
  });
  if (!r.body) throw new AiError(CUT);
  const reader = r.body.getReader(),
    decode = new TextDecoder();
  // Kept in pieces until a line ends: adding each to one text would copy a long line again and again.
  let held: string[] = [],
    size = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      const piece = done ? decode.decode() + '\n' : decode.decode(value, { stream: true });
      held.push(piece);
      size += piece.length;
      if (!piece.includes('\n')) {
        if (size > MAX_LINE) throw new AiError(CUT);
        continue;
      }
      const lines = held.join('').split(/\r?\n/);
      held = [lines.pop()!];
      size = held[0].length;
      for (const line of lines) {
        if (!line.startsWith('data:')) continue;
        const data = line.slice(5).trim();
        if (!data || data === '[DONE]') continue;
        let event: any;
        try {
          event = JSON.parse(data);
        } catch {
          throw new AiError(CUT);
        }
        yield event;
      }
      if (done) return;
    }
  } catch (e) {
    if (signal?.aborted) throw signal.reason;
    throw e instanceof AiError ? e : new AiError(CUT);
  } finally {
    await reader.cancel().catch(() => {});
  }
}

export const inStream = (e: any, usage: Usage) =>
  new AiError(
    `The service stopped with an error.${typeof e?.message === 'string' ? ` It said: ${e.message.slice(0, 300)}` : ''}`,
    { usage },
  );
