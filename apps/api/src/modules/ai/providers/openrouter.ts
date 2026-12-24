import { AiError, get, type Provider } from './base.ts';
import { askChat, bearer, listModels } from './compatible.ts';

const OPENROUTER = 'https://openrouter.ai/api/v1';

export const openrouter: Provider = {
  // It sells models from everyone at very different prices, so the choice is left to people.
  suggested: [],
  async models(env, conn) {
    // The list is public and accepts any key, so the key is checked first.
    await get(env, `${OPENROUTER}/key`, bearer(conn));
    const list = await listModels(env, conn, `${OPENROUTER}/models?supported_parameters=structured_outputs`);
    // Batch models answer hours later.
    return list.filter((m) => !m.id.endsWith(':batch'));
  },
  ask: (env, conn, a) =>
    askChat(env, conn, a, OPENROUTER).catch((e) => {
      // Here 403 is about this request, not about a wrong key.
      if (e instanceof AiError && e.status === 403)
        throw new AiError(
          'OpenRouter did not allow this request. The text was flagged, or the key has reached its limit or may not use this model.',
          { usage: e.usage, status: 403 },
        );
      throw e;
    }),
};
