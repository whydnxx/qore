import type { Database } from './database.ts';
import { migrations } from './migrations/index.ts';

/** Applies pending migrations in order, each in its own transaction. A lock keeps two starting servers from racing. */
export async function migrate(db: Database): Promise<string[]> {
  await db.exec(
    `create table if not exists schema_migrations (id text primary key, applied_at timestamptz not null default now())`,
  );
  const applied: string[] = [];
  for (const m of migrations) {
    await db.tx(async (sql) => {
      await sql(`select pg_advisory_xact_lock(7215331)`);
      if ((await sql(`select 1 from schema_migrations where id = $1`, [m.id])).length) return;
      for (const statement of m.sql) await sql(statement);
      await sql(`insert into schema_migrations (id) values ($1)`, [m.id]);
      applied.push(m.id);
    });
  }
  return applied;
}
