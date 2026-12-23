import { vi } from 'bun:test';
import type { Fetch } from '../src/kernel.ts';

/** Stands in for the AI services. The shapes come from each service's published reference and official client library. */
export const sse = (events: unknown[], named = false) =>
  new Response(
    events.map((e: any) => `${named ? `event: ${e.type}\n` : ''}data: ${JSON.stringify(e)}\n\n`).join('') +
      (named ? '' : 'data: [DONE]\n\n'),
    { headers: { 'content-type': 'text/event-stream' } },
  );
const halves = (s: string) => [s.slice(0, s.length >> 1), s.slice(s.length >> 1)];
export const claudeSays = (text: string, stop = 'end_turn') =>
  sse(
    [
      {
        type: 'message_start',
        message: { usage: { input_tokens: 100, cache_read_input_tokens: 20, output_tokens: 1 } },
      },
      { type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: '' } },
      { type: 'content_block_stop', index: 0 },
      { type: 'ping' },
      ...halves(text).map((t) => ({ type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: t } })),
      { type: 'message_delta', delta: { stop_reason: stop }, usage: { output_tokens: 50 } },
      { type: 'message_stop' },
    ],
    true,
  );
export const openaiSays = (text: string, response: object = { status: 'completed' }) =>
  sse(
    [
      { type: 'response.created', response: { status: 'in_progress' } },
      ...halves(text).map((delta) => ({ type: 'response.output_text.delta', delta })),
      {
        type: (response as any).status === 'completed' ? 'response.completed' : 'response.incomplete',
        response: { usage: { input_tokens: 120, output_tokens: 50 }, ...response },
      },
    ],
    true,
  );
export const geminiSays = (text: string, status = 'completed') =>
  sse([
    { event_type: 'interaction.created', interaction: { status: 'in_progress' } },
    { event_type: 'step.delta', index: 0, delta: { type: 'thought_summary', content: { text: 'hm' } } },
    ...halves(text).map((t) => ({ event_type: 'step.delta', index: 1, delta: { type: 'text', text: t } })),
    {
      event_type: 'interaction.completed',
      interaction: { status, usage: { total_input_tokens: 120, total_output_tokens: 30, total_thought_tokens: 20 } },
    },
  ]);
export const chatSays = (text: string, finish_reason = 'stop') =>
  sse([
    ...halves(text).map((content) => ({ choices: [{ delta: { content }, finish_reason: null }] })),
    { choices: [{ delta: {}, finish_reason }] },
    { choices: [], usage: { prompt_tokens: 120, completion_tokens: 50 } },
  ]);
export const json = (body: unknown, status = 200, headers = {}) => Response.json(body, { status, headers });

export type Call = { url: string; headers: Record<string, string>; body: any; signal?: AbortSignal };
/** A fetch whose answers the test decides, and which remembers what it was sent. */
export function fakeNetwork(reply: (c: Call) => Response | Promise<Response>) {
  const calls: Call[] = [];
  const net = { calls, reply, fetch: vi.fn() as unknown as Fetch };
  net.fetch = (async (url: any, init: any = {}) => {
    const c = {
      url: String(url),
      headers: init.headers ?? {},
      body: init.body && JSON.parse(init.body),
      signal: init.signal,
    };
    calls.push(c);
    return net.reply(c);
  }) as Fetch;
  return net;
}
export const DRAFT = {
  title: 'An expired card is refused',
  description: '',
  preconditions: 'A saved card that has expired',
  steps: [{ action: 'Pay with the expired card', expected: 'The page says the card has expired' }],
  priority: 'high',
  severity: 'critical',
  type: 'functional',
  tags: ['payment'],
  why: 'Nobody checks expired cards.',
};
