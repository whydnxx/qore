import type { OpenConnection } from '../../../kernel.ts';
import type { AiModel } from '@qore/shared/ai';
import { AiError, type Answer, CUT, DECLINED, get, inStream, type Provider, stream, TOO_LONG } from './base.ts';

const bearer = (c: OpenConnection): Record<string, string> =>
  c.secrets.apiKey ? { authorization: `Bearer ${c.secrets.apiKey}` } : {};

/** Ollama, OpenRouter, Mistral, a company gateway: whatever speaks OpenAI's older chat completions. */
export const compatible: Provider = {
  suggested: [],
  async models(env, conn) {
    const typed = conn.config.model ? [{ id: conn.config.model, label: conn.config.model }] : [];
    try {
      const { data = [] } = await get(env, `${conn.config.url}/models`, bearer(conn));
      const list: AiModel[] = data
        .filter((m: any) => typeof m?.id === 'string')
        .map((m: any) => ({ id: m.id, label: m.name ?? m.id }))
        .sort((x: AiModel, y: AiModel) => x.label.localeCompare(y.label));
      return [...typed.filter((t) => !list.some((m) => m.id === t.id)), ...list];
    } catch (e) {
      // Many gateways have no list. That is fine once someone has typed the model.
      if (typed.length && e instanceof AiError && [404, 405, 501].includes(e.status)) return typed;
      throw e;
    }
  },
  async ask(env, conn, a) {
    const send = async (format: boolean): Promise<Answer> => {
      const { usage } = a;
      let text = '',
        end = '';
      const events = stream(
        env,
        `${conn.config.url}/chat/completions`,
        bearer(conn),
        {
          model: a.model,
          messages: [
            // Not every server enforces the schema, so the model is told about it as well.
            {
              role: 'system',
              content: `${a.system}\n\nAnswer with one JSON object that follows this JSON Schema, and nothing else:\n${JSON.stringify(a.schema)}`,
            },
            { role: 'user', content: a.prompt },
          ],
          ...(format && {
            response_format: { type: 'json_schema', json_schema: { name: 'answer', strict: true, schema: a.schema } },
          }),
          stream: true,
          ...(format && { stream_options: { include_usage: true } }),
        },
        a.signal,
      );
      for await (const e of events) {
        if (e.error) throw inStream(typeof e.error === 'string' ? { message: e.error } : e.error, usage);
        const c = e.choices?.[0];
        if (typeof c?.delta?.content === 'string') text += c.delta.content;
        end = c?.finish_reason ?? end;
        if (e.usage) {
          usage.input = e.usage.prompt_tokens ?? 0;
          usage.output = e.usage.completion_tokens ?? 0;
        }
      }
      if (end === 'length') throw new AiError(TOO_LONG, { usage });
      if (end === 'content_filter') throw new AiError(DECLINED, { usage });
      if (!end) throw new AiError(CUT, { usage });
      return { text, usage };
    };
    return send(true).catch((e) => {
      // Older servers turn down the options they don't know. The instructions above still ask for the shape.
      if (e instanceof AiError && !e.refused && [400, 422].includes(e.status)) return send(false);
      throw e;
    });
  },
};
