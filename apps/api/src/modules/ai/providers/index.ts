import { z } from 'zod';
import type { ConnectionType, OpenConnection } from '../../../kernel.ts';
import { AiError, type Answer, type Provider } from './base.ts';
import { claude } from './claude.ts';
import { compatible } from './compatible.ts';
import { deepseek } from './deepseek.ts';
import { gemini } from './gemini.ts';
import { openai } from './openai.ts';
import { openrouter } from './openrouter.ts';
import { qwen } from './qwen.ts';

const providers: Record<string, Provider> = {
  claude,
  openai,
  gemini,
  deepseek,
  qwen,
  openrouter,
  openai_compatible: compatible,
};
export const providerOf = (conn: OpenConnection): Provider => {
  const p = providers[conn.kind];
  if (!p) throw new AiError('That connection is not an AI service.');
  return p;
};
export const aiKinds = Object.keys(providers);

/** Turns a zod object into the part of JSON Schema that every service accepts. Limits are applied to the answer instead. */
export function answerSchema(shape: z.ZodType): Record<string, unknown> {
  const drop = new Set(['$schema', 'default', 'minimum', 'maximum', 'minLength', 'maxLength', 'minItems', 'maxItems']);
  const clean = (x: any): any => {
    if (Array.isArray(x)) return x.map(clean);
    if (!x || typeof x !== 'object') return x;
    const out: any = {};
    for (const [k, v] of Object.entries(x))
      if (k === 'properties')
        out.properties = Object.fromEntries(Object.entries(v as object).map(([n, p]) => [n, clean(p)]));
      else if (!drop.has(k)) out[k] = clean(v);
    if (out.properties) Object.assign(out, { required: Object.keys(out.properties), additionalProperties: false });
    return out;
  };
  return clean(z.toJSONSchema(shape, { io: 'input' }));
}
/** Reads the answer. Models without enforced schemas like to add a code fence, or their thoughts, around it. */
export function readAnswer<T extends z.ZodType>(shape: T, answer: Answer): z.output<T> {
  const t = answer.text.replace(/^\s*<think>[\s\S]*?<\/think>/, '');
  for (const s of [t, t.slice(t.indexOf('{'), t.lastIndexOf('}') + 1)]) {
    let json: unknown;
    try {
      json = JSON.parse(s);
    } catch {
      continue;
    }
    const r = shape.safeParse(json);
    if (r.success) return r.data;
  }
  throw new AiError('The model did not answer in the form QORE needs. Try again, or choose a stronger model.', {
    usage: answer.usage,
  });
}

const key = (placeholder: string, hint: string) =>
  ({ name: 'apiKey', label: 'API key', type: 'secret', placeholder, hint }) as const;
const test: ConnectionType['test'] = async (env, conn) => {
  const list = await providerOf(conn).models(env, conn);
  if (!list.length)
    throw new Error(
      conn.kind === 'openai_compatible'
        ? 'It answered, but lists no models. Type the model to use in this connection.'
        : 'The key works, but it gives access to no models.',
    );
};
export const connections: ConnectionType[] = [
  {
    kind: 'claude',
    group: 'ai',
    label: 'Claude',
    about: 'Models from Anthropic, billed to your own Anthropic account.',
    fields: [key('sk-ant-…', 'Make one in the Claude Console, under API keys.')],
    test,
  },
  {
    kind: 'openai',
    group: 'ai',
    label: 'OpenAI (ChatGPT)',
    about:
      'The models behind ChatGPT, billed to your own OpenAI account. A ChatGPT subscription does not include this.',
    fields: [key('sk-…', 'Make one on the OpenAI platform site, under API keys.')],
    test,
  },
  {
    kind: 'gemini',
    group: 'ai',
    label: 'Gemini',
    about: 'Models from Google, billed to your own Google account.',
    fields: [key('', 'Make one in Google AI Studio.')],
    test,
  },
  {
    kind: 'deepseek',
    group: 'ai',
    label: 'DeepSeek',
    about: 'Models from DeepSeek, billed to your own DeepSeek account.',
    fields: [key('sk-…', 'Make one on the DeepSeek platform site, under API keys.')],
    test,
  },
  {
    kind: 'qwen',
    group: 'ai',
    label: 'Qwen',
    about: 'Models from Alibaba, billed to your own Alibaba Cloud account.',
    fields: [
      {
        name: 'url',
        label: 'Address',
        type: 'url',
        value: 'https://dashscope-intl.aliyuncs.com/compatible-mode/v1',
        hint: 'This one is for Singapore. A key works only in its own region, so for another, copy the OpenAI-compatible address from Model Studio.',
      },
      key('sk-…', 'Make one in Alibaba Cloud Model Studio, under API keys.'),
    ],
    test,
  },
  {
    kind: 'openrouter',
    group: 'ai',
    label: 'OpenRouter',
    about: 'Models from many companies, including DeepSeek and Qwen, through one OpenRouter account.',
    fields: [key('sk-or-…', 'Make one on the OpenRouter site, under Keys.')],
    test,
  },
  {
    kind: 'openai_compatible',
    group: 'ai',
    label: 'Another service',
    about: "Anything that accepts OpenAI's chat format, such as Ollama, Mistral or a company gateway.",
    fields: [
      {
        name: 'url',
        label: 'Address',
        type: 'url',
        placeholder: 'https://api.mistral.ai/v1',
        hint: 'The part before /chat/completions. It usually ends in /v1.',
      },
      { name: 'apiKey', label: 'API key', type: 'secret', optional: true, hint: 'Leave it empty if there is none.' },
      {
        name: 'model',
        label: 'Model',
        type: 'text',
        optional: true,
        hint: 'Only needed if the service does not list its models.',
      },
    ],
    test,
  },
];
