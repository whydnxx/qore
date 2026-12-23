import { tenantTable } from '../tenant.ts';

const ws = `workspace_id uuid not null references workspaces(id) on delete cascade`;
const id = `id uuid not null default gen_random_uuid(), ${ws}, primary key (workspace_id, id)`;
const stamps = `created_at timestamptz not null default now(), updated_at timestamptz not null default now()`;
const connection = `connection_id uuid not null, foreign key (workspace_id, connection_id) references connections(workspace_id, id) on delete cascade`;
const project = `foreign key (workspace_id, project_id) references projects(workspace_id, id) on delete cascade`;

export default {
  id: '0020_integrations',
  sql: [
    `create table issue_destinations (${id}, project_id uuid not null, ${project}, ${connection},
      target text not null, issue_type text not null default '', labels text[] not null default '{}',
      on_done text, on_reopen text, ${stamps}, unique (workspace_id, project_id, connection_id, target, issue_type))`,
    ...tenantTable('issue_destinations'),

    // One issue per defect. The defect itself keeps the address and key, so the link outlives the connection.
    `create table issue_links (${ws}, defect_id uuid not null, primary key (workspace_id, defect_id),
      connection_id uuid, ref text not null default '', url text not null default '', title text not null default '',
      state text not null check (state in ('creating','open','done')), status text not null default '', error text,
      synced_at timestamptz, next_sync_at timestamptz not null default now(), ${stamps},
      foreign key (workspace_id, defect_id) references defects(workspace_id, id) on delete cascade,
      foreign key (workspace_id, connection_id) references connections(workspace_id, id) on delete set null (connection_id))`,
    `create index issue_links_due on issue_links (next_sync_at) where state <> 'creating' and connection_id is not null`,
    ...tenantTable('issue_links'),

    `create table alerts (${id}, ${connection}, project_id uuid, ${project},
      events text[] not null, only_failures boolean not null default false, enabled boolean not null default true, ${stamps})`,
    ...tenantTable('alerts'),

    // The outbox. A row is written in the same transaction as the change it reports, so neither can exist alone.
    `create table alert_deliveries (${id}, ${connection}, event text not null, payload jsonb not null,
      status text not null default 'waiting' check (status in ('waiting','sent','failed')), attempts int not null default 0,
      next_at timestamptz not null default now(), response_status int, error text, sent_at timestamptz,
      created_at timestamptz not null default now())`,
    `create index alert_deliveries_due on alert_deliveries (next_at) where status = 'waiting'`,
    `create index alert_deliveries_log on alert_deliveries (workspace_id, created_at desc)`,
    ...tenantTable('alert_deliveries'),
  ],
};
