import type { Migration } from './index.ts';
import { tenantTable } from '../tenant.ts';

export default {
  id: '0010_ai',
  sql: [
    `create table ai_settings (
      workspace_id uuid primary key references workspaces(id) on delete cascade,
      enabled boolean not null default true, connection_id uuid, model text, language text not null default '',
      monthly_token_limit bigint, updated_at timestamptz not null default now(),
      foreign key (workspace_id, connection_id) references connections(workspace_id, id) on delete set null (connection_id))`,
    ...tenantTable('ai_settings'),
    // Service and model are copied, so the log stays true after a connection is changed or removed.
    `create table ai_requests (
      id uuid not null default gen_random_uuid(), workspace_id uuid not null references workspaces(id) on delete cascade,
      primary key (workspace_id, id), project_id uuid, kind text not null, subject text not null default '',
      status text not null default 'running' check (status in ('running','done','failed','stopped')),
      service text not null, model text not null, input_tokens int not null default 0, output_tokens int not null default 0,
      result jsonb, error text, created_by uuid, via text,
      created_at timestamptz not null default now(), finished_at timestamptz,
      foreign key (workspace_id, project_id) references projects(workspace_id, id) on delete set null (project_id),
      foreign key (workspace_id, created_by) references members(workspace_id, user_id))`,
    `create index ai_requests_recent on ai_requests (workspace_id, created_at desc)`,
    `create index ai_requests_running on ai_requests (created_at) where status = 'running'`,
    `create index ai_requests_results on ai_requests (created_at) where result is not null`,
    ...tenantTable('ai_requests'),
  ],
} as Migration;
