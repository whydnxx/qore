import type { Env, OpenConnection } from '../../../kernel.ts';
import { ServiceError, callJson } from '../http.ts';
import { type Api, type Issue, pathUnder, type Tracker, trim, webAddress, wiki } from './base.ts';

const KEY = /^[A-Z][A-Z0-9_]*-\d+$/;

export function jira(env: Env, conn: OpenConnection): Tracker {
  const base = trim(conn.config.url),
    { email } = conn.config,
    token = conn.secrets.token;
  // Cloud takes an email with an API token. Data Center takes a personal access token alone.
  const authorization = email
    ? `Basic ${btoa(String.fromCharCode(...new TextEncoder().encode(`${email}:${token}`)))}`
    : `Bearer ${token}`;
  const cloud = new URL(base).host.endsWith('.atlassian.net');
  let root = base;
  const api: Api = async (method, path, body) => {
    const go = () =>
      callJson(env, { service: 'Jira', url: `${root}/rest/api/2${path}`, method, body, headers: { authorization } });
    try {
      return await go();
    } catch (e) {
      // Atlassian's newer tokens, the ones with scopes, only work through its gateway, which wants the site's id.
      if (!cloud || root !== base || (e as ServiceError).upstream !== 401) throw e;
      const site = await callJson(env, { service: 'Jira', url: `${base}/_edge/tenant_info` }).catch(() => null);
      if (!/^[\w-]+$/.test(site?.data?.cloudId ?? '')) throw e;
      root = `https://api.atlassian.com/ex/jira/${site!.data.cloudId}`;
      return go();
    }
  };
  const get = async (ref: string): Promise<Issue> => {
    const { data } = await api('GET', `/issue/${encodeURIComponent(ref)}?fields=summary,status`),
      s = data.fields.status;
    return {
      ref: data.key,
      url: webAddress('Jira', `${base}/browse/${data.key}`),
      title: String(data.fields.summary),
      state: s.statusCategory?.key === 'done' ? 'done' : 'open',
      status: String(s.name),
    };
  };
  const readProject = async (t: string) => (await api('GET', `/project/${encodeURIComponent(t)}`)).data;
  return {
    service: 'Jira',
    get,
    parse(text, target) {
      const path = pathUnder(base, text),
        key =
          path !== null
            ? (/(?:^|\/)browse\/([^/]+)/.exec(path)?.[1] ?? new URL(text).searchParams.get('selectedIssue'))
            : text;
      const up = key?.toUpperCase() ?? '';
      if (KEY.test(up)) return up;
      const n = /^#?(\d+)$/.exec(text)?.[1];
      return n && target ? `${target}-${n}` : null;
    },
    check: async () => void (await api('GET', '/myself')),
    async targets(search) {
      // Data Center has no search for projects; it returns them all.
      const list: any[] = cloud
        ? (await api('GET', `/project/search?maxResults=50&orderBy=name&query=${encodeURIComponent(search)}`)).data
            .values
        : (await api('GET', '/project')).data;
      const find = search.toLowerCase();
      return list
        .map((p) => ({ value: p.key as string, label: `${p.key} ${p.name}` }))
        .filter((p) => p.label.toLowerCase().includes(find))
        .slice(0, 50);
    },
    issueTypes: async (t) =>
      ((await readProject(t)).issueTypes ?? []).filter((x: any) => !x.subtask).map((x: any) => String(x.name)),
    checkTarget: async (t) => (await readProject(t)).key,
    async create(t, d) {
      const { data } = await api('POST', '/issue', {
        fields: {
          project: { key: t },
          issuetype: { name: d.issueType || 'Bug' },
          summary: d.title.replace(/\s+/g, ' ').slice(0, 255),
          description: wiki(d),
          // Jira refuses a label with a space in it.
          ...(d.labels.length && { labels: d.labels.map((l) => l.replace(/\s+/g, '-')) }),
        },
      });
      // The answer has no status. The issue exists by now, so a failure to read it back must not look like a failure to make it.
      return get(data.key).catch(() => ({
        ref: data.key,
        url: webAddress('Jira', `${base}/browse/${data.key}`),
        title: d.title,
        state: 'open' as const,
        status: 'Open',
      }));
    },
  };
}
