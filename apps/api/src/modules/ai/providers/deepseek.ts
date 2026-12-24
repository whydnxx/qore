import type { Provider } from './base.ts';
import { askChat, listModels } from './compatible.ts';

const DEEPSEEK = 'https://api.deepseek.com';

export const deepseek: Provider = {
  suggested: ['deepseek-v4-pro', 'deepseek-flash'],
  models: (env, conn) => listModels(env, conn, `${DEEPSEEK}/models`),
  // Its chat takes no schema, only a promise of valid JSON. The instructions describe the shape.
  ask: (env, conn, a) => askChat(env, conn, a, DEEPSEEK, { type: 'json_object' }),
};
