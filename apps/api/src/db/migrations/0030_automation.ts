import { tenantTable } from '../tenant.ts';
import type { Migration } from './index.ts';

const id = `id uuid not null default gen_random_uuid()`;
const ws = `workspace_id uuid not null references workspaces(id) on delete cascade, primary key (workspace_id, id)`;
const project = `project_id uuid not null, foreign key (workspace_id, project_id) references projects(workspace_id, id) on delete cascade`;
const run = `run_id uuid not null, foreign key (workspace_id, run_id) references runs(workspace_id, id) on delete cascade`;
const member = (col: string) => `foreign key (workspace_id, ${col}) references members(workspace_id, user_id)`;
const status = `status text not null check (status in ('passed','failed','blocked','skipped'))`;

const tables: [string, string][] = [
  // One case can be covered by several automated tests. The first is cases.automation_id; the rest are here.
  [
    'case_tests',
    `${id}, ${ws}, ${project}, case_id uuid not null, name text not null, created_at timestamptz not null default now(), unique (project_id, name), foreign key (workspace_id, case_id) references cases(workspace_id, id) on delete cascade`,
  ],
  [
    'unmatched_tests',
    `${id}, ${ws}, ${project}, name text not null, title text not null, file text not null default '', ${status}, message text not null default '', last_run_id uuid, ignored_at timestamptz, first_seen timestamptz not null default now(), last_seen timestamptz not null default now(), unique (project_id, name), foreign key (workspace_id, last_run_id) references runs(workspace_id, id) on delete set null (last_run_id)`,
  ],
  // Kept until the test has a case, then moved into the run they came from.
  [
    'unmatched_results',
    `${id}, ${ws}, ${run}, unmatched_id uuid not null, test text not null, ${status}, comment text not null default '', duration_ms int, flaky boolean not null default false, created_by uuid, via text, created_at timestamptz not null default clock_timestamp(), foreign key (workspace_id, unmatched_id) references unmatched_tests(workspace_id, id) on delete cascade, ${member('created_by')}`,
  ],
  [
    'pipelines',
    `${id}, ${ws}, ${project}, name text not null, provider text not null check (provider in ('github','gitlab')), connection_id uuid, repository text not null, workflow text not null default '', ref text not null, run_input text not null default '', inputs jsonb not null default '{}', environment text not null default '', created_by uuid, created_at timestamptz not null default now(), updated_at timestamptz not null default now(), foreign key (workspace_id, connection_id) references connections(workspace_id, id) on delete set null (connection_id), ${member('created_by')}`,
  ],
  [
    'pipeline_runs',
    `${id}, ${ws}, ${project}, ${run}, pipeline_id uuid, connection_id uuid, name text not null, provider text not null, repository text not null, workflow text not null default '', ref text not null, status text not null default 'starting' check (status in ('starting','queued','running','passed','failed','cancelled','error')), external_id text, url text, error text, misses int not null default 0, next_check_at timestamptz not null default now() + interval '5 minutes', created_by uuid, created_at timestamptz not null default now(), finished_at timestamptz, foreign key (workspace_id, pipeline_id) references pipelines(workspace_id, id) on delete set null (pipeline_id), foreign key (workspace_id, connection_id) references connections(workspace_id, id) on delete set null (connection_id), ${member('created_by')}`,
  ],
];

export default {
  id: '0030_automation',
  sql: [
    // `test` is set on automated results only. One case can have several tests in one run, so a result needs to say which.
    `alter table results add column test text, add column flaky boolean not null default false`,
    ...tables.flatMap(([name, cols]) => [`create table ${name} (${cols})`, ...tenantTable(name)]),
    `create index results_automated on results (case_id, test, created_at desc) where test is not null`,
    `create index on case_tests (case_id)`,
    `create index on unmatched_tests (project_id, last_seen desc)`,
    `create index on unmatched_results (unmatched_id)`,
    `create index on pipeline_runs (run_id)`,
    `create index on pipeline_runs (pipeline_id, created_at desc)`,
    `create index on pipeline_runs (next_check_at) where status in ('starting','queued','running')`,
  ],
} as Migration;
