import { tenantTable } from '../tenant.ts';

export default {
  id: '0002_connections',
  sql: [
    `create table connections (
      id uuid not null, workspace_id uuid not null references workspaces(id) on delete cascade, primary key (workspace_id, id),
      kind text not null, name text not null, config jsonb not null default '{}', secrets text,
      last_error text, checked_at timestamptz, created_by uuid,
      created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
      foreign key (workspace_id, created_by) references members(workspace_id, user_id))`,
    `create index connections_kind on connections (workspace_id, kind)`,
    ...tenantTable('connections'),
  ],
};
