export default {
  id: '0061_password_resets',
  sql: [
    `create table password_resets (token_hash text primary key, user_id uuid not null references users(id) on delete cascade, expires_at timestamptz not null, created_at timestamptz not null default now())`,
    `create index on password_resets (user_id)`,
  ],
};
