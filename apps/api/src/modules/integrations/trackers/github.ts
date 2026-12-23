import type { Env, OpenConnection } from '../../../kernel.ts';
import { ServiceError, callJson } from '../http.ts';
import { type Api, type Issue, markdown, pathUnder, shortRef, split, type Tracker, trim, webAddress } from './base.ts';

/** People paste the address they see in the browser. The API lives elsewhere, in a place that depends on the edition. */
export function githubAddresses(typed = 'https://api.github.com') {
  const u = new URL(typed);
  if (u.host === 'github.com' || u.host === 'www.github.com' || u.host === 'api.github.com')
    return { api: 'https://api.github.com', web: 'https://github.com' };
  if (u.host.endsWith('.ghe.com')) {
    const host = u.host.replace(/^api\./, '');
    return { api: `https://api.${host}`, web: `https://${host}` };
  }
  const base = trim(typed).replace(/\/api(\/v3)?$/, '');
  return { api: `${base}/api/v3`, web: base };
}

export function githubApi(env: Env, conn: OpenConnection): Api {
  const { api } = githubAddresses(conn.config.url);
  return (method, path, body) =>
    callJson(env, {
      service: 'GitHub',
      url: api + path,
      method,
      body,
      headers: { authorization: `Bearer ${conn.secrets.token}`, accept: 'application/vnd.github+json' },
    });
}

/** Refuses "." and "..", which would climb to some other part of the API. */
export const githubPath = (t: string) => {
  if (!/^(?!\.{1,2}\/)[\w.-]+\/(?!\.{1,2}$)[\w.-]+$/.test(t))
    throw new ServiceError('Write the repository as owner/name.');
  return `/repos/${t}`;
};

export async function githubRepositories(api: Api, owner: string | undefined, search = '') {
  const find = search.toLowerCase(),
    found: { value: string; label: string }[] = [];
  const read = async (path: string) => {
    for (let page = 1; page <= 3; page++) {
      const { data } = await api<any[]>('GET', `${path}?sort=pushed&per_page=100&page=${page}`);
      for (const r of data)
        if (
          (!owner || r.full_name.toLowerCase().startsWith(`${owner.toLowerCase()}/`)) &&
          r.full_name.toLowerCase().includes(find)
        )
          found.push({ value: r.full_name, label: r.full_name });
      if (data.length < 100 || found.length >= 50) break;
    }
    return found.slice(0, 50);
  };
  if (!owner) return read('/user/repos');
  // `owner` may be an organization or a person, and only the first has a list that includes private repositories.
  return read(`/orgs/${encodeURIComponent(owner)}/repos`).catch((e) => {
    if ((e as ServiceError).upstream !== 404) throw e;
    return read('/user/repos');
  });
}

export function github(env: Env, conn: OpenConnection): Tracker {
  const api = githubApi(env, conn),
    { web } = githubAddresses(conn.config.url);
  const parse: Tracker['parse'] = (text, target) => {
    const m = /^([\w.-]+\/[\w.-]+)\/(?:issues|pull)\/(\d+)/.exec(pathUnder(web, text) ?? '');
    if (m) return `${m[1]}#${m[2]}`;
    return /^[\w.-]+\/[\w.-]+#\d+$/.test(text) ? text : shortRef(text, target);
  };
  const read = (i: any, fallback: string): Issue => {
    const url = webAddress('GitHub', i.html_url);
    return {
      ref: parse(url) ?? fallback,
      url,
      title: String(i.title),
      state: i.state === 'closed' ? 'done' : 'open',
      status:
        i.state !== 'closed'
          ? 'Open'
          : i.state_reason === 'not_planned'
            ? 'Closed as not planned'
            : i.state_reason === 'duplicate'
              ? 'Closed as duplicate'
              : 'Closed',
    };
  };
  return {
    service: 'GitHub',
    parse,
    check: async () => void (await api('GET', '/user')),
    targets: (search) => githubRepositories(api, conn.config.owner, search),
    issueTypes: async () => [],
    async checkTarget(t) {
      const { data } = await api('GET', githubPath(t));
      if (data.has_issues === false) throw new ServiceError(`Issues are turned off in ${data.full_name}.`);
      return data.full_name;
    },
    async create(t, d) {
      const { data } = await api('POST', `${githubPath(t)}/issues`, {
        title: d.title,
        body: markdown(d),
        labels: d.labels,
      });
      return read(data, `${t}#${data.number}`);
    },
    async get(ref) {
      const { target, number } = split(ref);
      return read((await api('GET', `${githubPath(target)}/issues/${number}`)).data, ref);
    },
  };
}
