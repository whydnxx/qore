import { conflict, type Ctx } from '../../kernel.ts';

export const linked = (c: Ctx, p: { id: string; key: string }, k: { number: number; title: string }, did: string) =>
  c.record({
    event: 'case.linked',
    summary: `${did} ${p.key}-${k.number} ${k.title}`,
    type: 'case',
    ref: `${p.key}-${k.number}`,
    projectId: p.id,
    projectKey: p.key,
  });
export async function checkFree(c: Ctx, p: { id: string; key: string }, caseId: string, name: string) {
  const [had] = await c.sql(
    `select k.id, k.number from cases k where k.project_id = $1 and k.deleted_at is null and (k.automation_id = $2 or exists (select 1 from case_tests t where t.case_id = k.id and t.name = $2)) limit 1`,
    [p.id, name],
  );
  if (had?.id === caseId) throw conflict('This case already has that test.');
  if (had) throw conflict(`${p.key}-${had.number} already has that test. Unlink it there first.`);
}
export async function addTest(c: Ctx, p: { id: string; key: string }, caseId: string, name: string) {
  await checkFree(c, p, caseId, name);
  // A deleted case may still hold the name.
  await c.sql(
    `insert into case_tests (workspace_id, project_id, case_id, name) values ($1,$2,$3,$4) on conflict (project_id, name) do update set case_id = excluded.case_id`,
    [c.workspaceId, p.id, caseId, name],
  );
}
