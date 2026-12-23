import type { Env, OpenConnection } from '../../../kernel.ts';
import { isTracker, type TrackerKind } from '@qore/shared/integrations';
import { ServiceError } from '../http.ts';
import { type GitConnection, type Tracker } from './base.ts';
import { github, githubApi, githubPath, githubRepositories } from './github.ts';
import { gitlab, gitlabApi, gitlabProjects } from './gitlab.ts';
import { jira } from './jira.ts';

const makers: Record<TrackerKind, (env: Env, conn: OpenConnection) => Tracker> = { github, gitlab, jira };
export function tracker(env: Env, conn: OpenConnection): Tracker {
  if (!isTracker(conn.kind)) throw new ServiceError(`${conn.name} does not hold issues.`);
  return makers[conn.kind](env, conn);
}
/** For features that need the rest of the GitHub or GitLab API, such as pipelines. */
export function gitConnection(env: Env, conn: OpenConnection): GitConnection {
  if (conn.kind === 'github') {
    const api = githubApi(env, conn);
    return {
      kind: 'github',
      api,
      repositories: (search) => githubRepositories(api, conn.config.owner, search),
      branches: async (r, search = '') =>
        (await api<any[]>('GET', `${githubPath(r)}/branches?per_page=100`)).data
          .map((b) => b.name as string)
          .filter((n) => n.includes(search)),
    };
  }
  if (conn.kind === 'gitlab') {
    const api = gitlabApi(env, conn);
    return {
      kind: 'gitlab',
      api,
      repositories: (search) => gitlabProjects(api, search),
      branches: async (r, search = '') =>
        (
          await api<any[]>(
            'GET',
            `/projects/${encodeURIComponent(r)}/repository/branches?per_page=100${search && `&search=${encodeURIComponent(search)}`}`,
          )
        ).data.map((b) => b.name as string),
    };
  }
  throw new ServiceError(`${conn.name} is not a GitHub or GitLab connection.`);
}
