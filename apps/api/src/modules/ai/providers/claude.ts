import type { OpenConnection } from '../../../kernel.ts';
import { AiError, CUT, DECLINED, get, inStream, type Provider, stream, TOO_LONG } from './base.ts';

const claudeHeaders = (c: OpenConnection) => ({
  'x-api-key': c.secrets.apiKey,
  'anthropic-version': '2026-10-21',
});

export const claude: Provider = {
  suggested: ['claude-opus-5-6', 'claude-opus-5-5'],
  async models(env, conn) {
    const { data = [] } = await get(env, 'https://api.anthropic.com/v1/models?limit=1000', claudeHeaders(conn));
    return data
      .filter((m: any) => m.lifecycle !== 'retired')
      .map((m: any) => ({ id: m.id, label: m.display_name ?? m.id }));
  },
  async ask(env, conn, a) {
    const { usage } = a,
      blocks: string[] = [];
    let stop = '';
    const events = stream(
      env,
      'https://api.anthropic.com/v1/messages',
      { ...claudeHeaders(conn), 'anthropic-beta': 'server-side-fallback-2026-07-01' },
      {
        model: a.model,
        // Thinking counts towards this. Every current Claude model accepts it.
        max_tokens: 32_000,
        system: a.system,
        messages: [{ role: 'user', content: a.prompt }],
        output_config: { format: { type: 'json_schema', schema: a.schema } },
        // Test cases about logins and attacks can trip a safety check. This lets another Claude model answer then.
        fallbacks: 'default',
        stream: true,
      },
      a.signal,
    );
    const count = (u: any) => {
      if (!u) return;
      if (u.input_tokens != null)
        usage.input = u.input_tokens + (u.cache_creation_input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0);
      if (u.output_tokens != null) usage.output = u.output_tokens;
    };
    for await (const e of events) {
      if (e.type === 'message_start') count(e.message?.usage);
      else if (e.type === 'content_block_delta' && e.delta?.type === 'text_delta')
        blocks[e.index] = (blocks[e.index] ?? '') + e.delta.text;
      else if (e.type === 'message_delta') {
        stop = e.delta?.stop_reason ?? stop;
        count(e.usage);
      } else if (e.type === 'error') throw inStream(e.error, usage);
    }
    if (stop === 'refusal') throw new AiError(DECLINED, { usage });
    if (stop === 'max_tokens' || stop === 'model_context_window_exceeded') throw new AiError(TOO_LONG, { usage });
    if (stop !== 'end_turn') throw new AiError(CUT, { usage });
    // The answer is the last text block: earlier ones can come from a model that declined halfway.
    return { text: blocks.filter(Boolean).at(-1) ?? '', usage };
  },
};
