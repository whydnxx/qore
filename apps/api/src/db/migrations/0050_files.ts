import { tenantTable } from '../tenant.ts';
import type { Migration } from './index.ts';

const ws = `workspace_id uuid not null references workspaces(id) on delete cascade`;
const to = (col: string, table: string) =>
  `foreign key (workspace_id, ${col}) references ${table}(workspace_id, id) on delete cascade`;
const member = (col: string) => `foreign key (workspace_id, ${col}) references members(workspace_id, user_id)`;

export default {
  id: '0050_files',
  sql: [
    // A file with no subject is one a person has picked but not posted yet. "ready" is set once its content is stored.
    `create table attachments (id uuid not null default gen_random_uuid(), ${ws}, primary key (workspace_id, id),
      project_id uuid not null, case_id uuid, defect_id uuid, result_id uuid, comment_id uuid,
      name text not null, size int not null default 0, type text not null default 'application/octet-stream', ready boolean not null default false,
      uploaded_by uuid, via text, created_at timestamptz not null default now(),
      check (num_nonnulls(case_id, defect_id, result_id, comment_id) <= 1),
      ${to('project_id', 'projects')}, ${to('case_id', 'cases')}, ${to('defect_id', 'defects')}, ${to('result_id', 'results')}, ${to('comment_id', 'comments')}, ${member('uploaded_by')})`,
    ...tenantTable('attachments'),
    `create index on attachments (project_id)`,
    ...['case_id', 'defect_id', 'result_id', 'comment_id'].map(
      (c) => `create index on attachments (${c}) where ${c} is not null`,
    ),
    `create index on attachments (created_at) where num_nonnulls(case_id, defect_id, result_id, comment_id) = 0 or not ready`,

    // Rows disappear in many ways: a deleted defect, a deleted workspace. The trigger notes every one of them, so the
    // stored content can be removed afterwards. Not a tenant table, because it outlives the workspace.
    `create table file_trash (key text primary key, next_try_at timestamptz not null default now())`,
    `create function trash_file() returns trigger language plpgsql security definer set search_path = public, pg_temp as $$ begin insert into file_trash (key) values (old.workspace_id || '/' || old.id) on conflict do nothing; return null; end $$`,
    `create trigger attachments_trash after delete on attachments for each row execute function trash_file()`,

    `alter table comments add column mentions jsonb not null default '[]', add column edited_at timestamptz`,

    `create table notification_settings (${ws}, user_id uuid not null, choices jsonb not null, primary key (workspace_id, user_id), ${member('user_id')})`,
    ...tenantTable('notification_settings'),
    `create table notifications (id bigint generated always as identity, ${ws}, primary key (workspace_id, id),
      user_id uuid not null, kind text not null, actor text not null, actor_id uuid,
      project_id uuid not null, case_id uuid, run_id uuid, defect_id uuid, comment_id uuid, excerpt text not null default '', count int not null default 1,
      in_app boolean not null default true, read_at timestamptz, created_at timestamptz not null default now(),
      email_due_at timestamptz, email_tries int not null default 0, emailed_at timestamptz,
      check (num_nonnulls(case_id, run_id, defect_id) = 1),
      ${member('user_id')}, ${to('project_id', 'projects')}, ${to('case_id', 'cases')}, ${to('run_id', 'runs')}, ${to('defect_id', 'defects')}, ${to('comment_id', 'comments')})`,
    ...tenantTable('notifications'),
    `create index on notifications (workspace_id, user_id, id desc) where in_app`,
    `create index on notifications (workspace_id, user_id) where in_app and read_at is null`,
    `create index on notifications (email_due_at) where email_due_at is not null`,
    ...['case_id', 'run_id', 'defect_id', 'comment_id'].map(
      (c) => `create index on notifications (${c}) where ${c} is not null`,
    ),
  ],
} as Migration;
