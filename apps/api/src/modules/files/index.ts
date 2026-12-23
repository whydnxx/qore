import type { Env, Module } from '../../kernel.ts';
import { attachmentEndpoints, dropDrafts, emptyTrash } from './attachments.ts';
import { dropOld, notificationEndpoints, onEvent, sendEmails } from './notifications.ts';
import { dropLostComments } from '../discussion.ts';

const HOUR = 3_600_000;
const swept = new WeakMap<Env, number>();

export default {
  name: 'files',
  endpoints: [...attachmentEndpoints, ...notificationEndpoints],
  onEvent,
  async tick(env) {
    if (Date.now() - (swept.get(env) ?? 0) > HOUR) {
      swept.set(env, Date.now());
      await dropLostComments(env);
      await dropDrafts(env);
      await dropOld(env);
    }
    // One failing must not hold up the other.
    const done = await Promise.allSettled([emptyTrash(env), sendEmails(env)]);
    for (const d of done) if (d.status === 'rejected') console.error('files background work:', d.reason);
  },
} satisfies Module;
