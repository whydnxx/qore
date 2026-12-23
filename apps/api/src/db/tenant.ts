/** Statements that make a table tenant-scoped: row level security pinned to the current workspace, plus grants for the app role. */
export const tenantTable = (name: string): string[] => [
  `alter table ${name} enable row level security`,
  `create policy tenant on ${name} using (workspace_id = nullif(current_setting('app.workspace_id', true), '')::uuid) with check (workspace_id = nullif(current_setting('app.workspace_id', true), '')::uuid)`,
  `grant select, insert, update, delete on ${name} to qore_app`,
];
