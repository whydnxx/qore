import { tenantTable } from '../tenant.ts';

// Tenant tables carry workspace_id in every foreign key. Postgres skips row level security when it checks foreign keys,
// so a plain key on `id` would let one workspace point at another's rows.
const id = `id uuid not null default gen_random_uuid()`;
const ws = `workspace_id uuid not null references workspaces(id) on delete cascade`;
const member = (col: string) => `foreign key (workspace_id, ${col}) references members(workspace_id, user_id)`;
const stamps = `created_at timestamptz not null default now(), updated_at timestamptz not null default now()`;
const project = `project_id uuid not null, foreign key (workspace_id, project_id) references projects(workspace_id, id) on delete cascade`;
const status = `check (status in ('passed','failed','blocked','skipped'))`;

const tenant: [string, string][] = [
  [
    'invites',
    `${id}, ${ws}, primary key (workspace_id, id), email text not null, role text not null, token_hash text not null unique, invited_by uuid, created_at timestamptz not null default now(), expires_at timestamptz not null`,
  ],
  [
    'api_tokens',
    `${id}, ${ws}, primary key (workspace_id, id), name text not null, prefix text not null, token_hash text not null unique, role text not null, created_by uuid, last_used_at timestamptz, created_at timestamptz not null default now(), ${member('created_by')}`,
  ],
  [
    'workflows',
    `${ws}, entity text not null check (entity in ('case','defect')), definition jsonb not null, primary key (workspace_id, entity)`,
  ],
  [
    'projects',
    `${id}, ${ws}, primary key (workspace_id, id), key text not null, name text not null, description text not null default '', archived_at timestamptz, next_case int not null default 1, next_run int not null default 1, next_defect int not null default 1, ${stamps}, unique (workspace_id, key)`,
  ],
  [
    'suites',
    `${id}, ${ws}, primary key (workspace_id, id), parent_id uuid, name text not null, position int not null default 0, ${stamps}, ${project}, foreign key (workspace_id, parent_id) references suites(workspace_id, id) on delete cascade`,
  ],
  [
    'cases',
    `${id}, ${ws}, primary key (workspace_id, id), suite_id uuid, number int not null, title text not null, description text not null default '', preconditions text not null default '', steps jsonb not null default '[]', priority text not null default 'medium', severity text not null default 'major', type text not null default 'functional', method text not null default 'manual', status text not null, tags text[] not null default '{}', automation_id text, custom jsonb not null default '{}', position int not null default 0, version int not null default 1, deleted_at timestamptz, created_by uuid, ${stamps}, ${project}, unique (project_id, number), foreign key (workspace_id, suite_id) references suites(workspace_id, id) on delete set null (suite_id), ${member('created_by')}`,
  ],
  [
    'case_versions',
    `${ws}, case_id uuid not null, version int not null, changed text[] not null, snapshot jsonb not null, changed_by uuid, created_at timestamptz not null default now(), primary key (workspace_id, case_id, version), foreign key (workspace_id, case_id) references cases(workspace_id, id) on delete cascade, ${member('changed_by')}`,
  ],
  [
    'plans',
    `${id}, ${ws}, primary key (workspace_id, id), name text not null, description text not null default '', owner_id uuid, ${stamps}, ${project}, ${member('owner_id')}`,
  ],
  [
    'plan_cases',
    `${ws}, plan_id uuid not null, case_id uuid not null, position int not null, primary key (workspace_id, plan_id, case_id), foreign key (workspace_id, plan_id) references plans(workspace_id, id) on delete cascade, foreign key (workspace_id, case_id) references cases(workspace_id, id) on delete cascade`,
  ],
  [
    'runs',
    `${id}, ${ws}, primary key (workspace_id, id), number int not null, name text not null, description text not null default '', environment text not null default '', plan_id uuid, status text not null default 'open' check (status in ('open','finished')), source text not null default 'manual' check (source in ('manual','ci')), created_by uuid, finished_at timestamptz, ${stamps}, ${project}, unique (project_id, number), foreign key (workspace_id, plan_id) references plans(workspace_id, id) on delete set null (plan_id), ${member('created_by')}`,
  ],
  // A run keeps its own copy of each case, so later edits never rewrite what was tested.
  [
    'run_cases',
    `${id}, ${ws}, primary key (workspace_id, id), run_id uuid not null, case_id uuid, position int not null, number int not null, title text not null, suite text not null default '', snapshot jsonb not null, status text not null default 'untested' check (status in ('passed','failed','blocked','skipped','untested')), assignee_id uuid, comment text, tested_by uuid, tested_at timestamptz, unique (run_id, case_id), foreign key (workspace_id, run_id) references runs(workspace_id, id) on delete cascade, foreign key (workspace_id, case_id) references cases(workspace_id, id) on delete set null (case_id), ${member('assignee_id')}, ${member('tested_by')}`,
  ],
  [
    'results',
    `${id}, ${ws}, primary key (workspace_id, id), run_id uuid not null, run_case_id uuid not null, case_id uuid, status text not null ${status}, comment text not null default '', duration_ms int, created_by uuid, via text, created_at timestamptz not null default now(), foreign key (workspace_id, run_id) references runs(workspace_id, id) on delete cascade, foreign key (workspace_id, run_case_id) references run_cases(workspace_id, id) on delete cascade, foreign key (workspace_id, case_id) references cases(workspace_id, id) on delete set null (case_id), ${member('created_by')}`,
  ],
  [
    'defects',
    `${id}, ${ws}, primary key (workspace_id, id), number int not null, title text not null, description text not null default '', severity text not null default 'major', status text not null, assignee_id uuid, reporter_id uuid, case_id uuid, run_id uuid, run_case_id uuid, external_url text, external_key text, ${stamps}, ${project}, unique (project_id, number), foreign key (workspace_id, case_id) references cases(workspace_id, id) on delete set null (case_id), foreign key (workspace_id, run_id) references runs(workspace_id, id) on delete set null (run_id), foreign key (workspace_id, run_case_id) references run_cases(workspace_id, id) on delete set null (run_case_id), ${member('assignee_id')}, ${member('reporter_id')}`,
  ],
  [
    'comments',
    `${id}, ${ws}, primary key (workspace_id, id), subject_type text not null check (subject_type in ('case','run','defect')), subject_id uuid not null, body text not null, created_by uuid, created_at timestamptz not null default now(), ${project}, ${member('created_by')}`,
  ],
  [
    'activity',
    `id bigint generated always as identity, ${ws}, primary key (workspace_id, id), project_id uuid, actor_id uuid, actor text not null, event text not null, summary text not null, subject_type text not null, subject_ref text, data jsonb not null default '{}', created_at timestamptz not null default now(), foreign key (workspace_id, project_id) references projects(workspace_id, id) on delete cascade`,
  ],
];

export default {
  id: '0001_core',
  sql: [
    `do $$ begin if not exists (select from pg_roles where rolname = 'qore_app') then create role qore_app nologin; end if; exception when duplicate_object or unique_violation then null; end $$`,
    // Managed Postgres logins are often not superusers, and need membership before they may switch to the role.
    `do $$ begin execute format('grant qore_app to %I', current_user); exception when others then null; end $$`,
    `grant usage on schema public to qore_app`,
    `create table users (id uuid primary key default gen_random_uuid(), email text not null unique check (email = lower(email)), name text not null, password_hash text not null, created_at timestamptz not null default now())`,
    `create table sessions (token_hash text primary key, user_id uuid not null references users(id) on delete cascade, created_at timestamptz not null default now(), expires_at timestamptz not null)`,
    `create table workspaces (id uuid primary key default gen_random_uuid(), slug text not null unique, name text not null, created_at timestamptz not null default now())`,
    // Removing someone keeps the row, so their name stays on past work.
    `create table members (workspace_id uuid not null references workspaces(id) on delete cascade, user_id uuid not null references users(id), role text not null check (role in ('owner','admin','lead','tester','viewer')), joined_at timestamptz not null default now(), removed_at timestamptz, primary key (workspace_id, user_id))`,
    ...tenantTable('members'),
    ...tenant.flatMap(([name, cols]) => [`create table ${name} (${cols})`, ...tenantTable(name)]),
    // People are shared between workspaces: the app role sees only those in the current one, and never a password hash.
    `alter table users enable row level security`,
    `create policy same_workspace on users for select to qore_app using (id in (select user_id from members))`,
    `grant select (id, name, email) on users to qore_app`,
    `alter table workspaces enable row level security`,
    `create policy current_workspace on workspaces to qore_app using (id = nullif(current_setting('app.workspace_id', true), '')::uuid)`,
    `grant select, update (name), delete on workspaces to qore_app`,
    `create index on sessions (user_id)`,
    `create index on suites (project_id, position)`,
    `create index on cases (project_id, suite_id, position) where deleted_at is null`,
    `create unique index on cases (project_id, automation_id) where automation_id is not null and deleted_at is null`,
    `create index on run_cases (run_id, position)`,
    `create index on run_cases (case_id, tested_at desc)`,
    `create index on results (run_case_id, created_at desc)`,
    `create index on results (case_id, created_at desc)`,
    `create index on defects (project_id, status)`,
    `create index on comments (subject_id, created_at)`,
    `create index on activity (workspace_id, project_id, id desc)`,
  ],
};
