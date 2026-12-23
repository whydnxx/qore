import type { Env, OpenConnection } from '../../../kernel.ts';
import { ServiceError, callJson } from '../http.ts';
import { type Api, type Issue, markdown, pathUnder, shortRef, split, type Tracker, trim, webAddress } from './base.ts';

const gitlabBase = (conn: OpenConnection) => trim(conn.config.url ?? 'https://gitlab.com').replace(/\/api\/v4$/, '');

export function gitlabApi(env: Env, conn: OpenConnection): Api {
  const base = gitlabBase(conn);
  return (method, path, body) =>
    callJson(env, {
      service: 'GitLab',
      url: `${base}/api/v4${path}`,
      method,
      body,
      headers: { authorization: `Bearer ${conn.secrets.token}` },
    });
}

export const gitlabProjects = async (api: Api, search = '') =>
  (
    await api<any[]>(
      'GET',
      `/projects?membership=true&simple=true&order_by=last_activity_at&per_page=50${search && `&search_namespaces=true&search=${encodeURIComponent(search)}`}`,
    )
  ).data.map((p) => ({ value: p.path_with_namespace as string, label: p.path_with_namespace as string }));

export function gitlab(env: Env, conn: OpenConnection): Tracker {
  const api = gitlabApi(env, conn),
    base = gitlabBase(conn),
    project = (t: string) => `/projects/${encodeURIComponent(t)}`;
  const parse: Tracker['parse'] = (text, target) => {
    const m = /^(.+?)\/(?:-\/)?(?:issues|work_items)\/(\d+)/.exec(pathUnder(base, text) ?? '');
    if (m) return `${m[1]}#${m[2]}`;
    return /^[\w.-]+(\/[\w.-]+)+#\d+$/.test(text) ? text : shortRef(text, target);
  };
  const read = (i: any, fallback: string): Issue => ({
    ref: i.references?.full ?? fallback,
    url: webAddress('GitLab', i.web_url),
    title: String(i.title),
    state: i.state === 'closed' ? 'done' : 'open',
    status: i.state === 'closed' ? 'Closed' : 'Open',
  });
  return {
    service: 'GitLab',
    parse,
    // A project or group token has a user of its own, so this works for those too.
    check: async () => void (await api('GET', '/user')),
    targets: (search) => gitlabProjects(api, search),
    issueTypes: async () => [],
    async checkTarget(t) {
      const { data } = await api('GET', project(t));
      if (data.issues_access_level === 'disabled' || data.issues_enabled === false)
        throw new ServiceError(`Issues are turned off in ${data.path_with_namespace}.`);
      return data.path_with_namespace;
    },
    async create(t, d) {
      // GitLab runs a line such as "/close" as a command, with the rights of whoever made the token.
      const description = markdown(d).replace(/^(\s*)\/(?=[a-z])/gim, '$1\\/');
      const { data } = await api('POST', `${project(t)}/issues`, {
        title: d.title.slice(0, 255),
        description,
        labels: d.labels.join(','),
      });
      return read(data, `${t}#${data.iid}`);
    },
    async get(ref) {
      const { target, number } = split(ref);
      return read((await api('GET', `${project(target)}/issues/${number}`)).data, ref);
    },
  };
}
