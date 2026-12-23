import { AiError, CUT, get, inStream, type Provider, stream, TOO_LONG } from './base.ts';

const GEMINI = 'https://generativelanguage.googleapis.com/v1beta';

export const gemini: Provider = {
  suggested: ['gemini-3.8-flash', 'gemini-3.6-flash'],
  async models(env, conn) {
    const { models = [] } = await get(env, `${GEMINI}/models?pageSize=1000`, {
      'x-goog-api-key': conn.secrets.apiKey,
    });
    return models
      .filter(
        (m: any) =>
          m.supportedGenerationMethods?.includes('generateContent') && !/image|tts|audio|embed|live/i.test(m.name),
      )
      .map((m: any) => ({ id: m.name.replace(/^models\//, ''), label: m.displayName ?? m.name }));
  },
  async ask(env, conn, a) {
    const { usage } = a;
    let text = '',
      status = '',
      why: unknown = null;
    const events = stream(
      env,
      `${GEMINI}/interactions`,
      { 'x-goog-api-key': conn.secrets.apiKey },
      {
        model: a.model,
        system_instruction: a.system,
        input: a.prompt,
        response_format: { type: 'text', mime_type: 'application/json', schema: a.schema },
        // Google stores interactions unless told not to.
        store: false,
        stream: true,
      },
      a.signal,
    );
    for await (const e of events) {
      if (e.event_type === 'step.delta' && e.delta?.type === 'text') text += e.delta.text;
      else if (e.event_type === 'error') throw inStream(e.error, usage);
      else if (e.event_type === 'interaction.completed') {
        status = e.interaction?.status ?? 'completed';
        why = e.interaction?.error;
        const u = e.interaction?.usage;
        usage.input = u?.total_input_tokens ?? 0;
        usage.output = (u?.total_output_tokens ?? 0) + (u?.total_thought_tokens ?? 0);
      }
    }
    if (status === 'incomplete') throw new AiError(TOO_LONG, { usage });
    if (status === 'failed') throw inStream(why, usage);
    if (status !== 'completed') throw new AiError(CUT, { usage });
    return { text, usage };
  },
};
