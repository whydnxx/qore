import { tenantTable } from '../tenant.ts';

const ws = `workspace_id uuid not null references workspaces(id) on delete cascade`;
export default {
  id: '0060_reports',
  sql: [
    `create table saved_reports (id uuid not null default gen_random_uuid(), ${ws}, primary key (workspace_id, id), project_id uuid not null, name text not null, last_days int, filter jsonb not null default '{}', created_by uuid, created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
      foreign key (workspace_id, project_id) references projects(workspace_id, id) on delete cascade, foreign key (workspace_id, created_by) references members(workspace_id, user_id))`,
    `create table run_shares (id uuid not null default gen_random_uuid(), ${ws}, primary key (workspace_id, id), run_id uuid not null, token_hash text not null unique, expires_at timestamptz, created_by uuid, created_at timestamptz not null default now(),
      foreign key (workspace_id, run_id) references runs(workspace_id, id) on delete cascade, foreign key (workspace_id, created_by) references members(workspace_id, user_id))`,
    `create index on results (run_id, created_at)`,
    ...tenantTable('saved_reports'),
    ...tenantTable('run_shares'),
  ],
};
