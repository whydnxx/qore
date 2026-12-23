import type { ConnectionType, Module } from '../../kernel.ts';
import alerts from './alerts.ts';
import issues from './issues.ts';
import { sendSlack, sendWebhook } from './senders.ts';
import { tracker } from './trackers/index.ts';

export { gitConnection } from './trackers/index.ts';
export type { GitConnection } from './trackers/base.ts';

const check: ConnectionType['test'] = (env, conn) => tracker(env, conn).check();

export default {
  name: 'integrations',
  endpoints: [...issues.endpoints, ...alerts.endpoints],
  connections: [
    {
      kind: 'github',
      group: 'tools',
      label: 'GitHub',
      about: 'Make issues from defects and follow their status. Works with github.com and GitHub Enterprise.',
      fields: [
        {
          name: 'token',
          label: 'Access token',
          type: 'secret',
          hint: 'In GitHub, open Settings, Developer settings, Fine-grained tokens. Pick the repositories, then allow Issues: Read and write. To start workflows, also allow Actions: Read and write.',
        },
        {
          name: 'url',
          label: 'Address',
          type: 'url',
          value: 'https://api.github.com',
          hint: 'Change this only for GitHub Enterprise, such as https://github.example.com/api/v3.',
        },
        {
          name: 'owner',
          label: 'Organization or user',
          type: 'text',
          optional: true,
          hint: 'Optional. Shows only their repositories when you pick one.',
        },
      ],
      test: check,
    },
    {
      kind: 'gitlab',
      group: 'tools',
      label: 'GitLab',
      about: 'Make issues from defects and follow their status. Works with gitlab.com and your own GitLab server.',
      fields: [
        {
          name: 'url',
          label: 'Address',
          type: 'url',
          value: 'https://gitlab.com',
          hint: 'For your own server, the address you open in the browser. If it is on a private network, the person who runs QORE must allow it with OUTBOUND_ALLOW.',
        },
        {
          name: 'token',
          label: 'Access token',
          type: 'secret',
          hint: 'A personal, group or project token with the "api" scope and at least the Reporter role. To start pipelines, it needs the Developer role.',
        },
      ],
      test: check,
    },
    {
      kind: 'jira',
      group: 'tools',
      label: 'Jira',
      about: 'Make Jira issues from defects and follow their status. Works with Jira Cloud and Jira Data Center.',
      fields: [
        {
          name: 'url',
          label: 'Address',
          type: 'url',
          placeholder: 'https://your-team.atlassian.net',
          hint: 'The address you open in the browser, without /browse or /jira.',
        },
        {
          name: 'email',
          label: 'Email',
          type: 'text',
          optional: true,
          adminOnly: true,
          hint: 'For Jira Cloud, the email of the account that made the token. Leave it empty for Data Center.',
        },
        {
          name: 'token',
          label: 'Token',
          type: 'secret',
          hint: 'For Cloud, an API token from id.atlassian.com. For Data Center, a personal access token from your profile.',
        },
      ],
      async test(env, conn) {
        if (!conn.config.email && new URL(conn.config.url).host.endsWith('.atlassian.net'))
          throw new Error('Jira Cloud also needs the email of the account that made the token.');
        await check(env, conn);
      },
    },
    {
      kind: 'slack',
      group: 'tools',
      label: 'Slack',
      about: 'Send alerts to a Slack channel. Each connection is one channel. Checking it posts a short message there.',
      fields: [
        {
          name: 'webhook',
          label: 'Webhook address',
          type: 'secret',
          placeholder: 'https://hooks.slack.com/services/…',
          hint: 'At api.slack.com/apps, create an app, turn on Incoming Webhooks, add one to a channel and copy its address.',
        },
      ],
      test: (env, conn) =>
        sendSlack(env, conn, { text: 'QORE is connected. The alerts you choose in QORE will arrive here.' }),
    },
    {
      kind: 'webhook',
      group: 'tools',
      label: 'Webhook',
      about: 'Send alerts to your own server as signed JSON. Checking it sends a "ping" event.',
      fields: [
        {
          name: 'url',
          label: 'Address',
          type: 'url',
          adminOnly: true,
          placeholder: 'https://example.com/hooks/qore',
          hint: 'It should answer with a 2xx status within 10 seconds.',
        },
        {
          name: 'secret',
          label: 'Signing secret',
          type: 'secret',
          hint: 'Make up a long random one. QORE signs each message with it, so your server can tell it is real.',
        },
      ],
      test: (env, conn) =>
        sendWebhook(env, conn, {
          id: crypto.randomUUID(),
          event: 'ping',
          payload: { event: 'ping', at: new Date().toISOString(), summary: 'QORE is checking this webhook.' },
        }),
    },
  ],
  async onEvent(c, e) {
    await issues.onEvent(c, e);
    await alerts.onEvent(c, e);
  },
  async tick(env) {
    // Settled, not all: trouble in one must not stop the other.
    const done = await Promise.allSettled([issues.tick(env), alerts.tick(env)]);
    for (const r of done) if (r.status === 'rejected') throw r.reason;
  },
} as Module;
