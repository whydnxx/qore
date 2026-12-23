import { z } from 'zod';
import { endpoint, numberParams, projectParams, text, title, writableProject } from '../../kernel.ts';
import { finishCiRun, importQuery, importReport, ingest, newCiRun, nudge } from './ingest.ts';
import { cleanTest } from './reports.ts';
import { findRun, openRun } from '../runs.ts';
import { RESULT_STATUSES } from '@qore/shared/types';

const liveResult = z.object({
  title: z.string().trim().min(1).max(1000).describe('The test and the groups around it'),
  file: z.string().max(1000).default('').describe('The spec file, relative to the project'),
  variant: z.string().max(200).optional().describe('The browser or device'),
  status: z.enum(RESULT_STATUSES),
  message: z.string().max(100_000).default(''),
  durationMs: z.number().min(0).nullish(),
  flaky: z.boolean().optional().describe('Passed, but only after a retry'),
  refs: z.array(z.string().max(300)).max(50).optional().describe('Text that names cases, such as "SHOP-12"'),
});

/** Reports from a finished job, and results sent while one runs. */
export const resultEndpoints = [
  endpoint({
    method: 'post',
    path: '/projects/{project}/import/junit',
    tag: 'Results',
    summary: 'Send a JUnit XML report. Creates a run, and any cases it has not seen',
    perm: 'execute',
    params: projectParams,
    rawBody: 'multipart/form-data',
    query: importQuery.omit({ format: true }).extend({ format: z.literal('junit').default('junit') }),
    handle: (c) => importReport(c, { createMissing: true }),
  }),
  endpoint({
    method: 'post',
    path: '/projects/{project}/import/report',
    tag: 'Automation',
    summary: 'Send a Playwright, Cypress or Mocha JSON report, or JUnit XML. Tests without a case wait for review',
    perm: 'execute',
    params: projectParams,
    rawBody: 'multipart/form-data',
    query: importQuery,
    handle: (c) => importReport(c, { createMissing: false }),
  }),
  endpoint({
    method: 'post',
    path: '/projects/{project}/automation/runs',
    tag: 'Automation',
    summary: 'Start an empty run that automated results will fill',
    perm: 'execute',
    params: projectParams,
    body: z.object({ name: title, environment: text(100).optional(), description: text(5000).optional() }),
    async handle(c) {
      const p = await writableProject(c, c.params.project),
        run = await newCiRun(c, p, c.body);
      await c.record({
        event: 'run.created',
        summary: `started run ${run.number} ${run.name}`,
        type: 'run',
        ref: String(run.number),
        projectId: p.id,
        projectKey: p.key,
        data: { number: run.number, name: run.name },
      });
      const [w] = await c.sql(`select slug from workspaces where id = $1`, [c.workspaceId]);
      return {
        ...(await findRun(c, p.id, run.number)),
        url: `${c.env.publicUrl}/w/${w.slug}/${p.key}/runs/${run.number}`,
      };
    },
  }),
  endpoint({
    method: 'post',
    path: '/projects/{project}/runs/{number}/automation/results',
    tag: 'Automation',
    summary: 'Send automated results while the tests are still running',
    perm: 'execute',
    params: numberParams,
    body: z.object({
      results: z.array(liveResult).min(1).max(1000),
      createMissing: z.boolean().default(false).describe('Create a case for each test that matches none'),
    }),
    async handle(c) {
      const p = await writableProject(c, c.params.project),
        run = await openRun(c, p.id, c.params.number);
      const out = await ingest(
        c,
        p,
        run.id,
        c.body.results.map((r) => cleanTest({ ...r, durationMs: r.durationMs ?? null })),
        c.body.createMissing,
      );
      await nudge(c, p, 'result.recorded', String(run.number));
      return out;
    },
  }),
  endpoint({
    method: 'post',
    path: '/projects/{project}/runs/{number}/automation/finish',
    tag: 'Automation',
    summary: 'Finish a run that automation filled',
    perm: 'execute',
    params: numberParams,
    async handle(c) {
      const p = await writableProject(c, c.params.project),
        run = await openRun(c, p.id, c.params.number);
      await finishCiRun(c, run as any);
      const out = await findRun(c, p.id, run.number);
      await c.record({
        event: 'run.finished',
        summary: `finished run ${run.number} ${run.name}`,
        type: 'run',
        ref: String(run.number),
        projectId: p.id,
        projectKey: p.key,
        data: { number: run.number, name: run.name, counts: out.counts },
      });
      return out;
    },
  }),
];
