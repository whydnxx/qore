import type { Env, OpenConnection } from '../../kernel.ts';
import { ServiceError } from '../integrations/http.ts';
import { gitConnection } from '../integrations/trackers/index.ts';
import type { PipelineOptions, PipelineStatus } from '@qore/shared/automation';

/** What the service said, as a sentence for the person who pressed the button. */
export class PipelineError extends Error {
  /** Trying again later may work, so keep following the pipeline. */
  temporary: boolean;
  status: number;
  constructor(message: string, status = 0) {
    super(message);
    this.status = status;
    this.temporary = !status || status === 429 || status >= 500;
  }
}
export interface Target {
  repository: string;
  workflow: string;
  ref: string;
}
export interface Started {
  externalId: string | null;
  url: string | null;
  status: PipelineStatus;
}
export interface Provider {
  options(repository: string): Promise<PipelineOptions>;
  start(t: Target, inputs: Record<string, string>): Promise<Started>;
  /** Null when the service has not listed the pipeline yet. */
  look(t: Target, externalId: string | null, since: string, taken: string[]): Promise<Started | null>;
  cancel(t: Target, externalId: string): Promise<void>;
}

/** The connection's own calls, with errors that also say whether waiting would help. */
function caller(env: Env, conn: OpenConnection) {
  const { api } = gitConnection(env, conn);
  return async (method: string, path: string, body?: unknown): Promise<{ status: number; data: any }> => {
    try {
      return await api(method, path, body);
    } catch (e) {
      if (!(e instanceof ServiceError)) throw e;
      // GitHub reports its rate limit as 403, which would otherwise look like a missing right.
      throw new PipelineError(e.message, e.upstream === 403 && e.whole ? 429 : e.upstream);
    }
  };
}
const explain = async <T>(work: Promise<T>, by: Record<number, string>): Promise<T> => {
  try {
    return await work;
  } catch (e) {
    if (e instanceof PipelineError && by[e.status]) {
      const said = /It said: ([^]*)/.exec(e.message)?.[1];
      throw new PipelineError(by[e.status] + (said ? ` It said: ${said}` : ''), e.status);
    }
    throw e;
  }
};
const enc = encodeURIComponent;
const path = (s: string) => s.split('/').map(enc).join('/');

const githubStatus = (r: { status: string | null; conclusion: string | null }): PipelineStatus =>
  r.status !== 'completed'
    ? r.status === 'in_progress'
      ? 'running'
      : 'queued'
    : r.conclusion === 'success' || r.conclusion === 'neutral'
      ? 'passed'
      : r.conclusion === 'cancelled' || r.conclusion === 'skipped' || r.conclusion === 'stale'
        ? 'cancelled'
        : 'failed';
function github(env: Env, conn: OpenConnection): Provider {
  const call = caller(env, conn);
  const repo = (r: string) => `/repos/${path(r.includes('/') || !conn.config.owner ? r : `${conn.config.owner}/${r}`)}`;
  const found = (r: any): Started => ({ externalId: String(r.id), url: r.html_url ?? null, status: githubStatus(r) });
  const missing = "GitHub can't find that repository, or the token may not see it.";
  return {
    async options(repository) {
      const base = repo(repository),
        { data: r } = await explain(call('GET', base), { 404: missing });
      const [branches, workflows] = await Promise.all([
        call('GET', `${base}/branches?per_page=100`),
        explain(call('GET', `${base}/actions/workflows?per_page=100`), {
          403: 'The token needs the "Actions" permission, with read and write.',
          404: 'GitHub Actions is off for that repository, or the token may not see it.',
        }),
      ]);
      return {
        defaultBranch: r.default_branch,
        branches: branches.data.map((b: any) => b.name),
        workflows: workflows.data.workflows
          .filter((w: any) => w.state === 'active' && /^\.github\/workflows\//.test(w.path))
          .map((w: any) => ({ file: w.path.split('/').pop(), name: w.name })),
      };
    },
    async start(t, inputs) {
      const send = (details: boolean) =>
        call('POST', `${repo(t.repository)}/actions/workflows/${enc(t.workflow)}/dispatches`, {
          ref: t.ref,
          inputs,
          ...(details && { return_run_details: true }),
        });
      const { data } = await explain(
        // GitHub Enterprise Server learned to return the new run's id later than github.com did.
        send(true).catch((e) => {
          if (e instanceof PipelineError && /return_run_details|permitted key/.test(e.message)) return send(false);
          throw e;
        }),
        {
          403: 'The token may not start workflows here. It needs the "Actions" permission, with read and write.',
          404: `GitHub can't find the workflow ${t.workflow} in ${t.repository}, or the token may not see it.`,
          422: `GitHub could not start ${t.workflow} on ${t.ref}. It needs a "workflow_dispatch" trigger that lists each input QORE sends.`,
        },
      );
      return {
        externalId: data?.workflow_run_id ? String(data.workflow_run_id) : null,
        url: data?.html_url ?? null,
        status: 'queued',
      };
    },
    async look(t, externalId, since, taken) {
      const base = repo(t.repository);
      if (externalId) return found((await call('GET', `${base}/actions/runs/${enc(externalId)}`)).data);
      // Older servers don't say which run a start made. It is the oldest one after it that no other start has claimed.
      const from = new Date(Date.parse(since) - 5000).toISOString().replace(/\.\d+Z$/, 'Z');
      const { data } = await call(
        'GET',
        `${base}/actions/workflows/${enc(t.workflow)}/runs?event=workflow_dispatch&per_page=50&created=${enc(`>=${from}`)}`,
      );
      const run = data.workflow_runs
        .filter((r: any) => !taken.includes(String(r.id)) && (r.head_branch ?? t.ref) === t.ref)
        .sort((a: any, b: any) => a.id - b.id)[0];
      return run ? found(run) : null;
    },
    async cancel(t, externalId) {
      await explain(call('POST', `${repo(t.repository)}/actions/runs/${enc(externalId)}/cancel`), {
        409: 'That workflow has already ended.',
      });
    },
  };
}

const GITLAB: Record<string, PipelineStatus> = {
  running: 'running',
  canceling: 'running',
  success: 'passed',
  failed: 'failed',
  canceled: 'cancelled',
  skipped: 'cancelled',
};
function gitlab(env: Env, conn: OpenConnection): Provider {
  const call = caller(env, conn);
  const repo = (r: string) => `/projects/${enc(r)}`;
  const found = (r: any): Started => ({
    externalId: String(r.id),
    url: r.web_url ?? null,
    status: GITLAB[r.status] ?? 'queued',
  });
  return {
    async options(repository) {
      const base = repo(repository),
        { data: r } = await explain(call('GET', base), {
          404: "GitLab can't find that project, or the token may not see it.",
        });
      const branches = await call('GET', `${base}/repository/branches?per_page=100`);
      return {
        defaultBranch: r.default_branch ?? '',
        branches: branches.data.map((b: any) => b.name),
        workflows: [],
      };
    },
    async start(t, inputs) {
      const { data } = await explain(
        call('POST', `${repo(t.repository)}/pipeline`, {
          ref: t.ref,
          variables: Object.entries(inputs).map(([key, value]) => ({ key, value })),
        }),
        {
          400: `GitLab could not start a pipeline on ${t.ref}.`,
          403: 'The token may not start pipelines here. It needs the "api" scope, and a role that may run pipelines and set variables.',
          404: "GitLab can't find that project, or the token may not see it.",
        },
      );
      return found(data);
    },
    async look(t, externalId) {
      return externalId ? found((await call('GET', `${repo(t.repository)}/pipelines/${enc(externalId)}`)).data) : null;
    },
    async cancel(t, externalId) {
      await call('POST', `${repo(t.repository)}/pipelines/${enc(externalId)}/cancel`);
    },
  };
}
export const providerFor = (env: Env, conn: OpenConnection): Provider =>
  conn.kind === 'gitlab' ? gitlab(env, conn) : github(env, conn);
