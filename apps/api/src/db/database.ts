/** The slice of Postgres QORE needs. Two drivers implement it: `pg` in production and PGlite in tests and the browser preview. */
export interface Sql {
  <T = Record<string, any>>(text: string, params?: unknown[]): Promise<T[]>;
}
export interface Database {
  tx<T>(fn: (sql: Sql) => Promise<T>): Promise<T>;
  exec(script: string): Promise<void>;
  listen(channel: string, onMessage: (payload: string) => void): Promise<void>;
  close(): Promise<void>;
}

/** Runs `fn` as the restricted role with row level security pinned to one workspace. Every tenant query goes through here. */
export function inWorkspace<T>(db: Database, workspaceId: string, fn: (sql: Sql) => Promise<T>): Promise<T> {
  return db.tx(async (sql) => {
    // The time limit is for each statement, so one workspace can't hold a shared connection without end.
    await sql(`select set_config('app.workspace_id', $1, true), set_config('statement_timeout', '60s', true)`, [
      workspaceId,
    ]);
    await sql(`set local role qore_app`);
    return fn(sql);
  });
}
