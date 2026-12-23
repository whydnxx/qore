import type { PGlite } from '@electric-sql/pglite';
import type { Database, Sql } from './database.ts';

export const pgliteParsers = { 20: Number, 1184: (v: string) => new Date(v).toISOString() };

export function wrapPglite(lite: PGlite): Database {
  return {
    tx: (fn) =>
      lite.transaction((t) => {
        const sql: Sql = async (text, params) => (await t.query(text, params as any[])).rows as any;
        return fn(sql);
      }) as any,
    async exec(script) {
      await lite.exec(script);
    },
    async listen(channel, onMessage) {
      await lite.listen(channel, onMessage);
    },
    async close() {
      await lite.close();
    },
  };
}
