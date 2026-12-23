import { z } from 'zod';
import {
  checkMember,
  endpoint,
  findProject,
  invalid,
  notFound,
  numberParams,
  patch,
  person,
  projectParams,
  takeNumber,
  text,
  title,
  writableProject,
  type Ctx,
  type Module,
} from '../kernel.ts';
import { checkMove, workflow } from './workspace.ts';
import { attachFiles, attachmentIds } from './files/attachments.ts';
import { SEVERITIES } from '@qore/shared/types';

const cols = `d.id, d.number, d.title, d.description, d.severity, d.status, ${person('d.assignee_id')} as assignee, ${person('d.reporter_id')} as reporter, k.number as "caseNumber", k.title as "caseTitle", r.number as "runNumber", (select variant from run_cases rc where rc.id = d.run_case_id) as "runVariant",
  d.external_url as "externalUrl", d.external_key as "externalKey", d.created_at as "createdAt", d.updated_at as "updatedAt"`;
const from = `defects d left join cases k on k.id = d.case_id left join runs r on r.id = d.run_id`;
export const findDefect = async (c: Ctx, projectId: string, number: number) => {
  const [d] = await c.sql(`select ${cols} from ${from} where d.project_id = $1 and d.number = $2`, [projectId, number]);
  if (!d) throw notFound('That defect');
  return d;
};
const body = z
  .object({
    title,
    description: text(20_000),
    severity: z.enum(SEVERITIES),
    status: z.string(),
    assigneeId: z.uuid().nullable(),
    externalUrl: z
      .url({ protocol: /^https?$/, error: 'Enter a web address.' })
      .max(2000)
      .nullable(),
    externalKey: text(100).nullable(),
  })
  .partial();

export default {
  name: 'defects',
  endpoints: [
    endpoint({
      method: 'get',
      path: '/projects/{project}/defects',
      tag: 'Defects',
      summary: 'List defects',
      perm: 'view',
      params: projectParams,
      query: z.object({
        status: z.string().optional(),
        assignee: z.uuid().optional(),
        case: z.coerce.number().int().optional(),
        limit: z.coerce.number().int().min(1).max(500).default(200),
      }),
      async handle(c) {
        const p = await findProject(c, c.params.project);
        return c.sql(
          `select ${cols} from ${from} where d.project_id = $1 and ($2::text is null or d.status = $2) and ($3::uuid is null or d.assignee_id = $3) and ($4::int is null or k.number = $4) order by array_position(array['critical','major','minor','trivial'], d.severity), d.number desc limit $5`,
          [p.id, c.query.status ?? null, c.query.assignee ?? null, c.query.case ?? null, c.query.limit],
        );
      },
    }),
    endpoint({
      method: 'post',
      path: '/projects/{project}/defects',
      tag: 'Defects',
      summary: 'Log a defect, optionally from a case in a run',
      perm: 'defects:write',
      params: projectParams,
      body: body.omit({ status: true }).extend({
        title,
        caseNumber: z.number().int().optional(),
        runNumber: z.number().int().optional(),
        variant: z.number().int().optional(),
        attachmentIds: attachmentIds.optional(),
      }),
      async handle(c) {
        const p = await writableProject(c, c.params.project),
          b = c.body;
        await checkMember(c, b.assigneeId);
        let caseId = null,
          runId = null,
          runCaseId = null;
        if (b.caseNumber) {
          const [k] = await c.sql(`select id from cases where project_id = $1 and number = $2`, [p.id, b.caseNumber]);
          if (!k) throw invalid('That test case is not in this project.');
          caseId = k.id;
        }
        if (b.runNumber) {
          const [r] = await c.sql(`select id from runs where project_id = $1 and number = $2`, [p.id, b.runNumber]);
          if (!r) throw invalid('That run is not in this project.');
          runId = r.id;
          if (caseId)
            runCaseId =
              (
                await c.sql(
                  `select id from run_cases where run_id = $1 and case_id = $2 and ($3::int is null or variant = $3) order by variant limit 1`,
                  [runId, caseId, b.variant ?? null],
                )
              )[0]?.id ?? null;
        }
        const number = await takeNumber(c, p.id, 'defect'),
          status = (await workflow(c, 'defect')).statuses[0].key;
        await c.sql(
          `insert into defects (workspace_id, project_id, number, title, description, severity, status, assignee_id, reporter_id, case_id, run_id, run_case_id, external_url, external_key) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)`,
          [
            c.workspaceId,
            p.id,
            number,
            b.title,
            b.description ?? '',
            b.severity ?? 'major',
            status,
            b.assigneeId ?? null,
            c.actor.userId,
            caseId,
            runId,
            runCaseId,
            b.externalUrl ?? null,
            b.externalKey ?? null,
          ],
        );
        const d = await findDefect(c, p.id, number);
        await attachFiles(c, p.id, 'defect', d.id, b.attachmentIds);
        await c.record({
          event: 'defect.created',
          summary: `logged BUG-${number} ${b.title}`,
          type: 'defect',
          ref: String(number),
          projectId: p.id,
          projectKey: p.key,
          data: { number, title: b.title, severity: d.severity, assigneeId: b.assigneeId ?? null },
        });
        return d;
      },
    }),
    endpoint({
      method: 'get',
      path: '/projects/{project}/defects/{number}',
      tag: 'Defects',
      summary: 'Get a defect',
      perm: 'view',
      params: numberParams,
      async handle(c) {
        return findDefect(c, (await findProject(c, c.params.project)).id, c.params.number);
      },
    }),
    endpoint({
      method: 'patch',
      path: '/projects/{project}/defects/{number}',
      tag: 'Defects',
      summary: 'Edit or move a defect',
      perm: 'defects:write',
      params: numberParams,
      body,
      async handle(c) {
        const p = await writableProject(c, c.params.project),
          b = c.body,
          [old] = await c.sql(
            `select id, title, status, assignee_id from defects where project_id = $1 and number = $2 for update`,
            [p.id, c.params.number],
          );
        if (!old) throw notFound('That defect');
        if (b.status !== undefined) await checkMove(c, 'defect', old.status, b.status);
        await checkMember(c, b.assigneeId);
        const u = patch({
          title: b.title,
          description: b.description,
          severity: b.severity,
          status: b.status,
          assignee_id: b.assigneeId,
          external_url: b.externalUrl,
          external_key: b.externalKey,
        });
        await c.sql(`update defects set ${u.set} where id = $1`, [old.id, ...u.values]);
        const d = await findDefect(c, p.id, c.params.number),
          moved = b.status && b.status !== old.status;
        const to = moved ? (await workflow(c, 'defect')).statuses.find((s) => s.key === b.status)!.label : '';
        await c.record({
          event: moved ? 'defect.moved' : 'defect.updated',
          summary: moved ? `moved BUG-${d.number} to ${to}` : `edited BUG-${d.number} ${d.title}`,
          type: 'defect',
          ref: String(d.number),
          projectId: p.id,
          projectKey: p.key,
          data: {
            number: d.number,
            title: d.title,
            severity: d.severity,
            status: d.status,
            assigneeId: b.assigneeId,
            // The edit form sends every field, so this says whether the person really changed.
            newAssigneeId: b.assigneeId !== old.assignee_id ? b.assigneeId : undefined,
          },
        });
        return d;
      },
    }),
    endpoint({
      method: 'delete',
      path: '/projects/{project}/defects/{number}',
      tag: 'Defects',
      summary: 'Delete a defect',
      perm: 'delete',
      params: numberParams,
      async handle(c) {
        const p = await writableProject(c, c.params.project),
          [d] = await c.sql(`delete from defects where project_id = $1 and number = $2 returning title`, [
            p.id,
            c.params.number,
          ]);
        if (!d) throw notFound('That defect');
        await c.record({
          event: 'defect.deleted',
          summary: `deleted BUG-${c.params.number} ${d.title}`,
          type: 'defect',
          projectId: p.id,
          projectKey: p.key,
        });
      },
    }),
  ],
} satisfies Module;
