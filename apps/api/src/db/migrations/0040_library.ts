import { tenantTable } from '../tenant.ts';
import type { Migration } from './index.ts';

const own = `id uuid not null default gen_random_uuid(), workspace_id uuid not null references workspaces(id) on delete cascade, primary key (workspace_id, id)`;
const stamps = `created_at timestamptz not null default now(), updated_at timestamptz not null default now()`;
const inProject = `foreign key (workspace_id, project_id) references projects(workspace_id, id) on delete cascade`;

export default {
  id: '0040_library',
  sql: [
    // No project means the field is on every project's cases.
    `create table custom_fields (${own}, project_id uuid, ${inProject}, name text not null,
      type text not null check (type in ('text','number','choice','choices','checkbox','date','person')),
      options jsonb not null default '[]', required boolean not null default false, hint text not null default '', position int not null default 0, ${stamps})`,
    ...tenantTable('custom_fields'),
    // Deleting only marks the row, because earlier versions of a case still point at it.
    `create table shared_steps (${own}, project_id uuid not null, ${inProject}, title text not null, steps jsonb not null default '[]', version int not null default 1, deleted_at timestamptz, ${stamps})`,
    `create index on shared_steps (project_id) where deleted_at is null`,
    ...tenantTable('shared_steps'),
    `create table saved_filters (${own}, project_id uuid not null, ${inProject}, owner_id uuid, foreign key (workspace_id, owner_id) references members(workspace_id, user_id),
      name text not null, query jsonb not null, shared boolean not null default false, ${stamps})`,
    `create index on saved_filters (project_id)`,
    ...tenantTable('saved_filters'),
    `alter table cases add column parameters jsonb not null default '{"names":[],"rows":[]}'`,
    // A case with parameters is in a run once for each set of values.
    `alter table run_cases add column variant int not null default 0`,
    `alter table run_cases drop constraint run_cases_run_id_case_id_key`,
    `alter table run_cases add unique (run_id, case_id, variant)`,
  ],
} as Migration;
