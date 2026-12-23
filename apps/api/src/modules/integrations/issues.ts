import { z } from 'zod';
import {
  conflict,
  endpoint,
  findProject,
  invalid,
  notFound,
  numberParams,
  patch,
  text,
  title,
  writableProject,
  type Ctx,
  type Module,
} from '../../kernel.ts';
import { TRACKERS, isTracker, type DefectIssue, type IssueLink } from '@qore/shared/integrations';
import { readSteps } from '../library/steps.ts';
import { flatSteps } from '@qore/shared/library';
import type { Step } from '@qore/shared/types';
import { openConnection, openConnections } from '../connections.ts';
import { workflow } from '../workspace.ts';
import { ServiceError } from './http.ts';
import { tracker } from './trackers/index.ts';
import { type Issue } from './trackers/base.ts';
import { bringBack, type Due, noteLink, saveLink, syncIssues } from './issue-sync.ts';

const idParams = z.object({ id: z.uuid() });
const destinationCols = `d.id, d.project_id as "projectId", p.key as "projectKey", d.connection_id as "connectionId", k.name as "connectionName", k.kind, d.target, d.issue_type as "issueType", d.labels, d.on_done as "onDone", d.on_reopen as "onReopen"`;
const destinationFrom = `issue_destinations d join projects p on p.id = d.project_id join connections k on k.id = d.connection_id`;
const linkCols = `l.connection_id as "connectionId", k.kind, k.name as "connectionName", l.ref, l.url, l.title, l.state, l.status, l.error, l.synced_at as "syncedAt"`;
// A server that stopped halfway through making an issue leaves a claim behind. After this long nobody is working on it.
const STALE_CLAIM = `l.state = 'creating' and l.updated_at < now() - interval '2 minutes'`;

const fields = z.object({
  connectionId: z.uuid('Choose where the issues go.'),
  projectId: z.uuid('Choose a project.'),
  target: z.string().trim().min(1, 'Choose where the issues go.').max(300),
  issueType: text(100).default(''),
  labels: z
    .array(
      z
        .string()
        .trim()
        .min(1)
        .max(50, 'Keep each label under 50 characters.')
        .regex(/^[^,]*$/, 'A label cannot have a comma.'),
    )
    .max(20)
    .default([]),
  onDone: z.string().nullable().default(null),
  onReopen: z.string().nullable().default(null),
});
async function getDestination(c: Ctx, id: string) {
  const [d] = await c.sql(`select ${destinationCols} from ${destinationFrom} where d.id = $1`, [id]);
  if (!d) throw notFound('That destination');
  return d;
}
/** Checks what can be checked here, then returns a function that asks the service whether the target exists. */
async function checkDestination(
  c: Ctx,
  b: { connectionId: string; target: string; issueType: string; onDone: string | null; onReopen: string | null },
) {
  const { statuses } = await workflow(c, 'defect');
  for (const f of ['onDone', 'onReopen'] as const)
    if (b[f] && !statuses.some((s) => s.key === b[f]))
      throw invalid('Choose a status from the workflow.', { [f]: 'Choose a status from the workflow.' });
  const conn = await openConnection(c.sql, c.env, b.connectionId);
  if (!isTracker(conn.kind))
    throw invalid('Choose GitHub, GitLab or Jira.', { connectionId: 'This one holds no issues.' });
  const t = tracker(c.env, conn);
  return async () => {
    try {
      const target = await t.checkTarget(b.target);
      if (conn.kind !== 'jira') return { target, issueType: '' };
      const types = await t.issueTypes(target),
        wanted = b.issueType || 'Bug',
        issueType = types.find((x) => x.toLowerCase() === wanted.toLowerCase());
      if (!issueType)
        throw invalid('Choose another issue type.', {
          issueType: `${target} has no "${wanted}". It has: ${types.join(', ')}.`,
        });
      return { target, issueType };
    } catch (e) {
      if (e instanceof ServiceError) throw invalid(e.message, { target: e.message });
      throw e;
    }
  };
}

async function readLink(c: Ctx, defectId: string): Promise<IssueLink | null> {
  const [l] = await c.sql(
    `select ${linkCols} from issue_links l left join connections k on k.id = l.connection_id where l.defect_id = $1 and not (${STALE_CLAIM})`,
    [defectId],
  );
  return (l as IssueLink) ?? null;
}
async function defectIssue(c: Ctx, projectId: string, defectId: string): Promise<DefectIssue> {
  return {
    link: await readLink(c, defectId),
    destinations: await c.sql(
      `select d.id, k.kind, d.target, d.issue_type as "issueType", k.name as "connectionName" from ${destinationFrom} where d.project_id = $1 order by d.created_at`,
      [projectId],
    ),
    connected: (await c.sql(`select 1 from connections where kind = any($1) limit 1`, [TRACKERS])).length > 0,
  };
}
async function lockDefect(c: Ctx, key: string, number: number) {
  const p = await writableProject(c, key),
    [d] = await c.sql(
      `select id, number, title, description, external_url, case_id, run_id, run_case_id from defects where project_id = $1 and number = $2 for update`,
      [p.id, number],
    );
  if (!d) throw notFound('That defect');
  return { p, d };
}
async function refuseIfLinked(c: Ctx, defectId: string) {
  const link = await readLink(c, defectId);
  if (link?.state === 'creating') throw conflict('An issue is being made for this defect. Wait a moment.');
  if (link) throw conflict(`This defect is already linked to ${link.ref}. Unlink it first.`);
}
/** The steps as they were in the run where it failed, or else as they are in the case now. */
async function context(c: Ctx, p: { key: string }, d: Record<string, any>) {
  const [w] = await c.sql(`select slug from workspaces`),
    base = `${c.env.publicUrl}/w/${w.slug}/${p.key}`,
    [k] = await c.sql(`select number, steps from cases where id = $1`, [d.case_id]),
    [own] = await readSteps(c, [k?.steps ?? []]),
    [rc] = await c.sql(`select snapshot->'steps' as steps from run_cases where id = $1`, [d.run_case_id]),
    [r] = await c.sql(`select number from runs where id = $1`, [d.run_id]);
  const steps = ((rc?.steps ?? flatSteps(own)) as Partial<Step>[])
    .filter((s) => typeof s?.action === 'string' && s.action.trim())
    .map((s) => ({ action: s.action!, expected: s.expected ?? '' }));
  return {
    steps,
    links: [
      { label: `QORE BUG-${d.number}`, url: `${base}/defects/${d.number}` },
      ...(k ? [{ label: `Test case ${p.key}-${k.number}`, url: `${base}/cases/${k.number}` }] : []),
      ...(r ? [{ label: `Run ${r.number}`, url: `${base}/runs/${r.number}` }] : []),
    ],
  };
}

export default {
  name: 'issues',
  endpoints: [
    endpoint({
      method: 'get',
      path: '/connections/{id}/issue-targets',
      tag: 'Integrations',
      summary: 'List the repositories or Jira projects a connection can see',
      perm: 'integrations:write',
      params: idParams,
      query: z.object({ search: z.string().trim().max(200).default('') }),
      async handle(c) {
        const t = tracker(c.env, await openConnection(c.sql, c.env, c.params.id));
        return () => t.targets(c.query.search);
      },
    }),
    endpoint({
      method: 'get',
      path: '/connections/{id}/issue-types',
      tag: 'Integrations',
      summary: 'List the issue types of a Jira project',
      perm: 'integrations:write',
      params: idParams,
      query: z.object({ target: z.string().trim().min(1).max(300) }),
      async handle(c) {
        const t = tracker(c.env, await openConnection(c.sql, c.env, c.params.id));
        return () => t.issueTypes(c.query.target);
      },
    }),
    endpoint({
      method: 'get',
      path: '/issue-destinations',
      tag: 'Integrations',
      summary: 'List where defects can be sent as issues',
      perm: 'view',
      handle: (c) => c.sql(`select ${destinationCols} from ${destinationFrom} order by p.name, d.created_at`),
    }),
    endpoint({
      method: 'post',
      path: '/issue-destinations',
      tag: 'Integrations',
      summary: "Choose a repository or Jira project for a project's defects",
      perm: 'integrations:write',
      body: fields,
      async handle(c) {
        const b = c.body;
        if (!(await c.sql(`select 1 from projects where id = $1`, [b.projectId])).length)
          throw invalid('Choose a project.', { projectId: 'Choose a project.' });
        const ask = await checkDestination(c, b);
        return async () => {
          const t = await ask();
          return c.again(async (c2) => {
            const id = crypto.randomUUID();
            await c2.sql(
              `insert into issue_destinations (workspace_id, id, project_id, connection_id, target, issue_type, labels, on_done, on_reopen) values ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
              [c.workspaceId, id, b.projectId, b.connectionId, t.target, t.issueType, b.labels, b.onDone, b.onReopen],
            );
            const d = await getDestination(c2, id);
            await c2.record({
              event: 'destination.created',
              summary: `set ${d.target} as a place for ${d.projectKey} defects`,
              type: 'integration',
              ref: id,
            });
            return d;
          });
        };
      },
    }),
    endpoint({
      method: 'patch',
      path: '/issue-destinations/{id}',
      tag: 'Integrations',
      summary: 'Edit an issue destination',
      perm: 'integrations:write',
      params: idParams,
      // Defaults would reset whatever a partial edit leaves out.
      body: z.object({
        target: fields.shape.target.optional(),
        issueType: text(100).optional(),
        labels: fields.shape.labels.unwrap().optional(),
        onDone: z.string().nullable().optional(),
        onReopen: z.string().nullable().optional(),
      }),
      async handle(c) {
        const old = await getDestination(c, c.params.id),
          next = { ...old, ...c.body } as any,
          ask = await checkDestination(c, next);
        return async () => {
          const t = await ask();
          return c.again(async (c2) => {
            const u = patch({
              target: t.target,
              issue_type: t.issueType,
              labels: c.body.labels,
              on_done: c.body.onDone,
              on_reopen: c.body.onReopen,
            });
            await c2.sql(`update issue_destinations set ${u.set} where id = $1`, [old.id, ...u.values]);
            await c2.record({
              event: 'destination.updated',
              summary: `changed how ${old.projectKey} defects go to ${t.target}`,
              type: 'integration',
              ref: old.id,
            });
            return getDestination(c2, old.id);
          });
        };
      },
    }),
    endpoint({
      method: 'delete',
      path: '/issue-destinations/{id}',
      tag: 'Integrations',
      summary: 'Remove an issue destination. Issues already made stay linked',
      perm: 'integrations:write',
      params: idParams,
      async handle(c) {
        const old = await getDestination(c, c.params.id);
        await c.sql(`delete from issue_destinations where id = $1`, [old.id]);
        await c.record({
          event: 'destination.deleted',
          summary: `removed ${old.target} as a place for ${old.projectKey} defects`,
          type: 'integration',
          ref: old.id,
        });
      },
    }),

    endpoint({
      method: 'get',
      path: '/projects/{project}/defects/{number}/issue',
      tag: 'Defects',
      summary: "Get a defect's linked issue, and where one could be made",
      perm: 'view',
      params: numberParams,
      async handle(c) {
        const p = await findProject(c, c.params.project),
          [d] = await c.sql(`select id from defects where project_id = $1 and number = $2`, [p.id, c.params.number]);
        if (!d) throw notFound('That defect');
        return defectIssue(c, p.id, d.id);
      },
    }),
    endpoint({
      method: 'post',
      path: '/projects/{project}/defects/{number}/issue',
      tag: 'Defects',
      summary: 'Make an issue in GitHub, GitLab or Jira from a defect',
      perm: 'defects:write',
      params: numberParams,
      body: z.object({
        destinationId: z.uuid('Choose where the issue goes.'),
        title: title.optional(),
        description: text(20_000).optional(),
      }),
      async handle(c) {
        const { p, d } = await lockDefect(c, c.params.project, c.params.number);
        await refuseIfLinked(c, d.id);
        if (d.external_url)
          throw conflict('This defect already has a link to an issue. Link that issue, or remove the address first.');
        const dest = await getDestination(c, c.body.destinationId);
        if (dest.projectId !== p.id) throw notFound('That destination');
        const t = tracker(c.env, await openConnection(c.sql, c.env, dest.connectionId)),
          { steps, links } = await context(c, p, d);
        // Claims the defect, so a second click can't make a second issue.
        await c.sql(
          `insert into issue_links (workspace_id, defect_id, connection_id, state) values ($1, $2, $3, 'creating')
           on conflict (workspace_id, defect_id) do update set connection_id = excluded.connection_id, state = 'creating', updated_at = now()`,
          [c.workspaceId, d.id, dest.connectionId],
        );
        return async () => {
          let issue: Issue;
          try {
            issue = await t.create(dest.target, {
              title: c.body.title ?? d.title,
              description: c.body.description ?? d.description,
              steps,
              links,
              labels: dest.labels,
              issueType: dest.issueType,
            });
          } catch (e) {
            await c.again((c2) =>
              c2.sql(`delete from issue_links where defect_id = $1 and state = 'creating'`, [d.id]),
            );
            throw e;
          }
          return c.again(async (c2) => {
            await saveLink(c2, d.id, dest.connectionId, issue);
            await c2.record({
              event: 'defect.linked',
              summary: `made ${issue.ref} from BUG-${d.number}`,
              type: 'defect',
              ref: String(d.number),
              projectId: p.id,
              projectKey: p.key,
              data: {
                number: d.number,
                title: d.title,
                issue: { ref: issue.ref, url: issue.url, status: issue.status },
              },
            });
            return defectIssue(c2, p.id, d.id);
          });
        };
      },
    }),
    endpoint({
      method: 'put',
      path: '/projects/{project}/defects/{number}/issue',
      tag: 'Defects',
      summary: 'Link a defect to an issue that already exists',
      perm: 'defects:write',
      params: numberParams,
      body: z.object({
        issue: z
          .string()
          .trim()
          .min(1, "Paste the issue's address.")
          .max(2000)
          .describe('Its address, or a number such as #12 together with destinationId'),
        destinationId: z.uuid().optional(),
      }),
      async handle(c) {
        const { p, d } = await lockDefect(c, c.params.project, c.params.number);
        await refuseIfLinked(c, d.id);
        const dest = c.body.destinationId ? await getDestination(c, c.body.destinationId) : null;
        if (dest && dest.projectId !== p.id) throw notFound('That destination');
        const all = await openConnections(c.sql, c.env, [...TRACKERS]),
          // The chosen destination goes first: "#12" only means something there.
          conns = [...all].sort((a, b) => Number(b.id === dest?.connectionId) - Number(a.id === dest?.connectionId));
        for (const conn of conns) {
          const t = tracker(c.env, conn),
            ref = t.parse(c.body.issue, conn.id === dest?.connectionId ? dest?.target : undefined);
          if (!ref) continue;
          return async () => {
            const issue = await t.get(ref).catch((e) => {
              throw e instanceof ServiceError ? invalid(e.message, { issue: e.message }) : e;
            });
            return c.again(async (c2) => {
              await lockDefect(c2, p.key, d.number);
              await refuseIfLinked(c2, d.id);
              await saveLink(c2, d.id, conn.id, issue);
              await c2.record({
                event: 'defect.linked',
                summary: `linked BUG-${d.number} to ${issue.ref}`,
                type: 'defect',
                ref: String(d.number),
                projectId: p.id,
                projectKey: p.key,
                data: {
                  number: d.number,
                  title: d.title,
                  issue: { ref: issue.ref, url: issue.url, status: issue.status },
                },
              });
              return defectIssue(c2, p.id, d.id);
            });
          };
        }
        const message = conns.length
          ? `That is not an issue in ${conns.map((k) => k.name).join(' or ')}. Paste its full address.`
          : 'Connect GitHub, GitLab or Jira first.';
        throw invalid(message, { issue: message });
      },
    }),
    endpoint({
      method: 'post',
      path: '/projects/{project}/defects/{number}/issue/refresh',
      tag: 'Defects',
      summary: "Read the linked issue's status now",
      perm: 'defects:write',
      params: numberParams,
      async handle(c) {
        const { p, d } = await lockDefect(c, c.params.project, c.params.number),
          link = await readLink(c, d.id);
        if (!link || link.state === 'creating') throw notFound('A linked issue');
        if (!link.connectionId) throw conflict('Its connection was removed, so the status no longer updates.');
        const t = tracker(c.env, await openConnection(c.sql, c.env, link.connectionId)),
          due: Due = {
            workspace_id: c.workspaceId,
            defect_id: d.id,
            connection_id: link.connectionId,
            ref: link.ref,
            state: link.state,
          };
        return async () => {
          try {
            await bringBack(c.env, due, t.service, await t.get(link.ref));
          } catch (e) {
            if (e instanceof ServiceError) await noteLink(c.env, due, e.message);
            throw e;
          }
          return c.again((c2) => defectIssue(c2, p.id, d.id));
        };
      },
    }),
    endpoint({
      method: 'delete',
      path: '/projects/{project}/defects/{number}/issue',
      tag: 'Defects',
      summary: 'Unlink the issue. The issue itself is left alone',
      perm: 'defects:write',
      params: numberParams,
      async handle(c) {
        const { p, d } = await lockDefect(c, c.params.project, c.params.number),
          link = await readLink(c, d.id);
        if (!link) throw notFound('A linked issue');
        if (link.state === 'creating') throw conflict('An issue is being made for this defect. Wait a moment.');
        await c.sql(`delete from issue_links where defect_id = $1`, [d.id]);
        await c.sql(`update defects set external_url = null, external_key = null, updated_at = now() where id = $1`, [
          d.id,
        ]);
        await c.record({
          event: 'defect.unlinked',
          summary: `unlinked BUG-${d.number} from ${link.ref}`,
          type: 'defect',
          ref: String(d.number),
          projectId: p.id,
          projectKey: p.key,
          data: { number: d.number, title: d.title },
        });
      },
    }),
  ],
  async onEvent(c, e) {
    // Someone typed another address over the linked one in the defect's form. What we know is about the old issue.
    if (e.event !== 'defect.updated' && e.event !== 'defect.moved') return;
    await c.sql(
      `with gone as (
         delete from issue_links l using defects d where d.id = l.defect_id and d.project_id = $1 and d.number = $2
           and l.state <> 'creating' and d.external_url is distinct from l.url returning l.defect_id, l.ref)
       update defects d set external_key = null from gone where d.id = gone.defect_id and d.external_key = gone.ref`,
      [e.projectId, Number(e.ref)],
    );
  },
  tick: (env) => syncIssues(env),
} satisfies Module;
