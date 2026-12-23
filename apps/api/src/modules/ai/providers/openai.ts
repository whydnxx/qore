import { AiError, CUT, DECLINED, get, inStream, type Provider, stream, TOO_LONG } from './base.ts';

export const openai: Provider = {
  suggested: ['gpt-6.3-astra', 'gpt-6.2-sol'],
  async models(env, conn) {
    const { data = [] } = await get(env, 'https://api.openai.com/v1/models', {
      authorization: `Bearer ${conn.secrets.apiKey}`,
    });
    // The list has every model the account can use and does not say what each is for.
    const other =
      /embed|whisper|tts|audio|image|dall-e|moderation|realtime|transcribe|sora|davinci|babbage|gpt-3\.5|instruct/i;
    return data
      .filter((m: any) => !other.test(m.id))
      .sort((x: any, y: any) => (y.created ?? 0) - (x.created ?? 0))
      .map((m: any) => ({ id: m.id, label: m.id }));
  },
  async ask(env, conn, a) {
    const { usage } = a;
    let text = '',
      refused = false,
      end: any = null;
    const events = stream(
      env,
      'https://api.openai.com/v1/responses',
      { authorization: `Bearer ${conn.secrets.apiKey}` },
      {
        model: a.model,
        instructions: a.system,
        input: a.prompt,
        text: { format: { type: 'json_schema', name: 'answer', schema: a.schema, strict: true } },
        // Otherwise OpenAI keeps a copy of the text to fetch later, which QORE never does.
        store: false,
        stream: true,
      },
      a.signal,
    );
    for await (const e of events) {
      if (e.type === 'response.output_text.delta') text += e.delta;
      else if (e.type === 'response.refusal.delta') refused = true;
      else if (e.type === 'error') throw inStream(e, usage);
      else if (['response.completed', 'response.incomplete', 'response.failed'].includes(e.type)) {
        end = e.response;
        usage.input = end?.usage?.input_tokens ?? 0;
        usage.output = end?.usage?.output_tokens ?? 0;
      }
    }
    if (refused || end?.incomplete_details?.reason === 'content_filter') throw new AiError(DECLINED, { usage });
    if (end?.status === 'failed') throw inStream(end.error, usage);
    if (end?.incomplete_details?.reason === 'max_output_tokens') throw new AiError(TOO_LONG, { usage });
    if (end?.status !== 'completed') throw new AiError(CUT, { usage });
    return { text, usage };
  },
};
