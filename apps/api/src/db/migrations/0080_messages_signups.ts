import type { Migration } from './index.ts';
import { tenantTable } from '../tenant.ts';

export default {
  id: '0080_messages_signups',
  sql: [
    // What an automated test said, kept once however many results it counts for. Goes away with its run.
    `create table result_messages (workspace_id uuid not null references workspaces(id) on delete cascade, id uuid not null, run_id uuid not null, body text not null,
      primary key (workspace_id, id), foreign key (workspace_id, run_id) references runs(workspace_id, id) on delete cascade)`,
    `create index on result_messages (run_id)`,
    ...tenantTable('result_messages'),
    // No foreign key: a run takes its results and its messages with it, in no fixed order.
    ...['results', 'run_cases'].map((t) => `alter table ${t} add column message_id uuid`),
    // Addresses that asked for an account and still have to show that they get mail there.
    `create table signups (token_hash text primary key, email text not null, expires_at timestamptz not null)`,
    `create index on signups (email)`,
  ],
} as Migration;
