/** Stand-ins for GitHub, GitLab, Jira, Slack and a webhook receiver, with answers shaped like the ones they document. */
export function fakeServices() {
  const issues = new Map<string, { title: string; body: any; closed: boolean; reason?: string }>();
  const calls: { method: string; url: string; headers: Headers; body: any; raw: string }[] = [];
  const state = {
    issues,
    calls,
    /** Answers these before anything else does, by host. */
    broken: new Map<string, () => Response | Promise<Response>>(),
    to: (host: string) => calls.filter((c) => new URL(c.url).host === host),
  };
  const json = (body: unknown, status = 200, headers = {}) =>
    new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });
  const make = (prefix: string, title: string, body: any) => {
    const n = [...issues.keys()].filter((k) => k.startsWith(prefix)).length + 1;
    issues.set(prefix + n, { title, body, closed: false });
    return n;
  };
  const hub = (repo: string, n: number) => {
    const i = issues.get(`${repo}#${n}`);
    return i
      ? json({
          number: n,
          title: i.title,
          state: i.closed ? 'closed' : 'open',
          state_reason: i.reason ?? null,
          html_url: `https://github.com/${repo}/issues/${n}`,
        })
      : json({ message: 'Not Found' }, 404);
  };
  const lab = (path: string, n: number) => {
    const i = issues.get(`${path}#${n}`);
    return i
      ? json({
          iid: n,
          title: i.title,
          state: i.closed ? 'closed' : 'opened',
          web_url: `https://git.example.com/gitlab/${path}/-/issues/${n}`,
          references: { short: `#${n}`, full: `${path}#${n}` },
        })
      : json({ message: '404 Not found' }, 404);
  };
  const fetch = (async (input: any, init: any = {}) => {
    const url = new URL(String(input)),
      method = init.method ?? 'GET',
      headers = new Headers(init.headers),
      body = init.body ? JSON.parse(init.body) : undefined,
      auth = headers.get('authorization');
    calls.push({ method, url: url.href, headers, body, raw: init.body });
    const broken = state.broken.get(url.host);
    if (broken) return broken();
    let m: RegExpExecArray | null;
    const on = (verb: string, re: RegExp) => method === verb && (m = re.exec(url.pathname));
    switch (url.host) {
      case 'api.github.com':
        if (auth !== 'Bearer gh-token') return json({ message: 'Bad credentials' }, 401);
        if (on('GET', /^\/user$/)) return json({ login: 'qa' });
        if (on('GET', /^\/orgs\/acme\/repos$/)) return json({ message: 'Not Found' }, 404);
        if (on('GET', /^\/user\/repos$/))
          return json(['acme/shop', 'acme/app', 'other/thing'].map((full_name) => ({ full_name })));
        if (on('GET', /^\/repos\/(acme\/quiet)$/i)) return json({ full_name: 'acme/quiet', has_issues: false });
        if (on('GET', /^\/repos\/(acme\/shop)$/i)) return json({ full_name: 'acme/shop', has_issues: true });
        if (on('POST', /^\/repos\/(acme\/shop)\/issues$/)) {
          const r = hub(m![1], make(`${m![1]}#`, body.title, body));
          return new Response(r.body, { status: 201 });
        }
        if (on('GET', /^\/repos\/([^/]+\/[^/]+)\/issues\/(\d+)$/)) return hub(m![1], Number(m![2]));
        return json({ message: 'Not Found' }, 404);
      case 'git.example.com': {
        if (auth !== 'Bearer gl-token') return json({ message: '401 Unauthorized' }, 401);
        const path = url.pathname.replace('/gitlab/api/v4', '');
        if (path === '/user') return json({ username: 'qa' });
        if (path === '/projects') return json([{ path_with_namespace: 'web/team/shop' }]);
        const p = /^\/projects\/([^/]+)(\/issues(?:\/(\d+))?)?$/.exec(path),
          name = decodeURIComponent(p?.[1] ?? '');
        if (name !== 'web/team/shop') return json({ message: '404 Project Not Found' }, 404);
        if (!p![2]) return json({ path_with_namespace: name, issues_access_level: 'enabled' });
        return method === 'POST' ? lab(name, make(`${name}#`, body.title, body)) : lab(name, Number(p![3]));
      }
      case 'acme.atlassian.net':
      case 'api.atlassian.com': {
        if (url.pathname === '/_edge/tenant_info') return json({ cloudId: 'cloud-1' });
        // The fake account has a token with scopes, which the site itself refuses.
        if (url.host === 'acme.atlassian.net') return json({ message: 'Unauthorized' }, 401);
        if (auth !== `Basic ${btoa('qa@example.com:jira-token')}`) return json({}, 401);
        const path = url.pathname.replace('/ex/jira/cloud-1/rest/api/2', '');
        if (path === '/myself') return json({ displayName: 'QA' });
        if (path === '/project/search') return json({ values: [{ key: 'WEB', name: 'Website' }] });
        if (path === '/project/WEB')
          return json({
            key: 'WEB',
            issueTypes: [
              { name: 'Bug', subtask: false },
              { name: 'Task', subtask: false },
              { name: 'Sub-task', subtask: true },
            ],
          });
        if (path === '/issue' && method === 'POST') {
          if (body.fields.summary.includes('strict'))
            return json({ errorMessages: [], errors: { customfield_1: 'Team is required.' } }, 400);
          return json({ id: '1', key: `WEB-${make('WEB-', body.fields.summary, body)}` }, 201);
        }
        const k = /^\/issue\/(WEB-\d+)$/.exec(path)?.[1],
          i = k && issues.get(k);
        return i
          ? json({
              key: k,
              fields: {
                summary: i.title,
                status: i.closed
                  ? { name: 'Shipped', statusCategory: { key: 'done' } }
                  : { name: 'To Do', statusCategory: { key: 'new' } },
              },
            })
          : json({ errorMessages: ['Issue does not exist or you do not have permission to see it.'], errors: {} }, 404);
      }
      case 'hooks.slack.com':
        return url.pathname === '/services/good' ? new Response('ok') : new Response('no_service', { status: 404 });
      case 'hook.example.com':
        return new Response(null, { status: 204 });
    }
    throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ENOTFOUND' } });
  }) as typeof globalThis.fetch;
  return { ...state, fetch };
}
export const KINDS = {
  github: { kind: 'github', values: { token: 'gh-token', url: 'https://api.github.com', owner: 'acme' } },
  gitlab: { kind: 'gitlab', values: { token: 'gl-token', url: 'https://git.example.com/gitlab/' } },
  jira: {
    kind: 'jira',
    values: { token: 'jira-token', url: 'https://acme.atlassian.net', email: 'qa@example.com' },
  },
  slack: { kind: 'slack', values: { webhook: 'https://hooks.slack.com/services/good' } },
  webhook: { kind: 'webhook', values: { url: 'https://hook.example.com/qore', secret: 'signing-secret' } },
};
