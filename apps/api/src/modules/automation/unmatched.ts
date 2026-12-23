import { z } from 'zod';
import { conflict, endpoint, findProject, invalid, projectParams, text, writableProject } from '../../kernel.ts';
import { adopt, importedSuite, unmatchedById } from './ingest.ts';
import { findCase, insertCases, updateCase } from '../cases.ts';
import { PRIORITIES } from '@qore/shared/types';
import { addTest } from './case-links.ts';

const ids = z.array(z.uuid()).min(1, 'Choose at least one test.').max(500);

/** Tests that match no case yet: link them, make cases from them, or ignore them. */
export const unmatchedEndpoints = [
  endpoint({
    method: 'get',
    path: '/projects/{project}/automation/unmatched',
    tag: 'Automation',
    summary: 'List automated tests that match no case',
    perm: 'view',
    params: projectParams,
    query: z.object({
      q: z.string().max(200).optional(),
      ignored: z.enum(['true', 'false']).default('false'),
      run: z.coerce.number().int().optional().describe('Only tests with results waiting from this run'),
      limit: z.coerce.number().int().min(1).max(200).default(50),
      offset: z.coerce.number().int().min(0).default(0),
    }),
    async handle(c) {
      const p = await findProject(c, c.params.project),
        q = c.query;
      const where = `u.project_id = $1 and (u.ignored_at is not null) = $2 and ($3::text is null or u.name ilike '%' || $3 || '%')
          and ($4::int is null or exists (select 1 from unmatched_results w join runs r on r.id = w.run_id where w.unmatched_id = u.id and r.number = $4))`;
      const v = [p.id, q.ignored === 'true', q.q ? q.q.replace(/[\\%_]/g, '\\$&') : null, q.run ?? null];
      const [{ total }] = await c.sql(`select count(*)::int as total from unmatched_tests u where ${where}`, v);
      const items = await c.sql(
        `select u.id, u.name, u.title, u.file, u.status, u.message, (select count(*)::int from unmatched_results w where w.unmatched_id = u.id) as waiting,
          (select number from runs where id = u.last_run_id) as "lastRun", u.last_seen as "lastSeen", u.ignored_at is not null as ignored
          from unmatched_tests u where ${where} order by u.file, u.title, u.id limit $5 offset $6`,
        [...v, q.limit, q.offset],
      );
      return { total, items };
    },
  }),
  endpoint({
    method: 'post',
    path: '/projects/{project}/automation/unmatched/link',
    tag: 'Automation',
    summary: 'Link automated tests to a case, and add their waiting results to it',
    perm: 'cases:write',
    params: projectParams,
    body: z.object({ ids, case: z.number({ error: 'Choose a case.' }).int().positive().describe('The case number') }),
    async handle(c) {
      const p = await writableProject(c, c.params.project),
        tests = await unmatchedById(c, p.id, c.body.ids),
        k = await findCase(c, p.id, c.body.case);
      for (const [i, t] of tests.entries())
        if (i === 0 && !k.automationId) await updateCase(c, p, k.number, { automationId: t.name, method: 'automated' });
        else await addTest(c, p, k.id, t.name);
      if (k.method !== 'automated') await updateCase(c, p, k.number, { method: 'automated' });
      await adopt(c, new Map(tests.map((t) => [t.id, k.id])));
      await c.record({
        event: 'case.linked',
        summary: `linked ${tests.length === 1 ? 'an automated test' : `${tests.length} automated tests`} to ${p.key}-${k.number} ${k.title}`,
        type: 'case',
        ref: `${p.key}-${k.number}`,
        projectId: p.id,
        projectKey: p.key,
      });
      return { linked: tests.length };
    },
  }),
  endpoint({
    method: 'post',
    path: '/projects/{project}/automation/unmatched/create',
    tag: 'Automation',
    summary: 'Create a case for each automated test, and add their waiting results',
    perm: 'cases:write',
    params: projectParams,
    body: z.object({
      ids,
      title: text(300).optional().describe('For a single test. Otherwise each case takes the name of its test'),
      suiteId: z.uuid().nullish().describe(`Leave out for the "Imported from CI" suite`),
      priority: z.enum(PRIORITIES).default('medium'),
    }),
    async handle(c) {
      const p = await writableProject(c, c.params.project),
        b = c.body,
        tests = await unmatchedById(c, p.id, b.ids);
      if (
        b.suiteId &&
        !(await c.sql(`select 1 from suites where id = $1 and project_id = $2`, [b.suiteId, p.id])).length
      )
        throw invalid('That suite is not in this project.', { suiteId: 'Choose a suite in this project.' });
      const suiteId = b.suiteId === undefined ? await importedSuite(c, p) : b.suiteId;
      const [taken] = await c.sql(
        `select number from cases where project_id = $1 and deleted_at is null and automation_id = any($2::text[])`,
        [p.id, tests.map((t) => t.name)],
      );
      if (taken) throw conflict(`${p.key}-${taken.number} already has one of those tests. Reload the page.`);
      const made = await insertCases(
        c,
        p,
        tests.map((t) => ({
          title: ((tests.length === 1 && b.title) || t.title).slice(0, 300),
          automationId: t.name,
          method: 'automated' as const,
          priority: b.priority,
          suiteId,
        })),
      );
      await adopt(c, new Map(tests.map((t, i) => [t.id, made[i].id])));
      await c.record({
        event: 'case.imported',
        summary: `created ${made.length === 1 ? 'a case' : `${made.length} cases`} from automated tests`,
        type: 'case',
        ref: `${p.key}-${made[0].number}`,
        projectId: p.id,
        projectKey: p.key,
      });
      return { created: made.map((m) => m.number) };
    },
  }),
  endpoint({
    method: 'post',
    path: '/projects/{project}/automation/unmatched/ignore',
    tag: 'Automation',
    summary: 'Ignore automated tests, or list them again',
    perm: 'cases:write',
    params: projectParams,
    body: z.object({ ids, ignored: z.boolean() }),
    async handle(c) {
      const p = await writableProject(c, c.params.project),
        tests = await unmatchedById(c, p.id, c.body.ids);
      await c.sql(
        `update unmatched_tests set ignored_at = ${c.body.ignored ? 'now()' : 'null'} where id = any($1::uuid[])`,
        [tests.map((t) => t.id)],
      );
      await c.record({
        event: 'automation.ignored',
        summary: `${c.body.ignored ? 'ignored' : 'stopped ignoring'} ${tests.length === 1 ? 'an automated test' : `${tests.length} automated tests`}`,
        type: 'project',
        projectId: p.id,
        projectKey: p.key,
      });
    },
  }),
];
