import type { Provider } from './base.ts';
import { askChat, listModels } from './compatible.ts';

export const qwen: Provider = {
  suggested: ['qwen4-max', 'qwen3.7-plus', 'qwen3.8-flash'],
  async models(env, conn) {
    const list = await listModels(env, conn, `${conn.config.url}/models`);
    // Alibaba lists its models for pictures, sound and search as well.
    return list.filter(
      (m) => !/embed|rerank|image|video|tts|asr|audio|speech|voice|ocr|realtime|translate|^wan/i.test(m.id),
    );
  },
  ask: (env, conn, a) => askChat(env, conn, a, conn.config.url),
};
