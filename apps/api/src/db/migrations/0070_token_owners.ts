import type { Migration } from './index.ts';

const removed = (col: string) =>
  `exists (select 1 from members m where m.workspace_id = x.workspace_id and m.user_id = x.${col} and m.removed_at is not null)`;

export default {
  id: '0070_token_owners',
  sql: [
    // Two tokens can share a name, so what a token made is known by its ID. No foreign key: it outlives the token.
    ...['comments', 'attachments', 'ai_requests'].map((t) => `alter table ${t} add column token_id uuid`),
    // Removing a person now takes the access they handed out with it. This does the same for people removed before.
    `delete from api_tokens x where ${removed('created_by')}`,
    `delete from invites x where ${removed('invited_by')}`,
  ],
} as Migration;
