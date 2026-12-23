import pg from 'pg';
import type { Database, Sql } from './database.ts';

pg.types.setTypeParser(20, Number);
pg.types.setTypeParser(1184, (v: string) => new Date(v).toISOString());

export function connect(url: string, max = 10): Database {
  // When every connection is busy, a request fails after a while instead of waiting without end.
  const pool = new pg.Pool({ connectionString: url, max, connectionTimeoutMillis: 15_000 });
  // An idle client losing its connection must not take the process down; the pool replaces it.
  pool.on('error', (e) => console.error('postgres pool:', e.message));
  let listener: pg.Client | undefined,
    closed = false;
  const listeners = new Map<string, (payload: string) => void>();

  async function openListener(): Promise<void> {
    const client = new pg.Client({ connectionString: url });
    const retry = () => {
      if (!closed && listener === client) {
        listener = undefined;
        setTimeout(() => openListener().catch(retryLater), 1000);
      }
    };
    client.on('error', retry);
    client.on('end', retry);
    client.on('notification', (m) => listeners.get(m.channel)?.(m.payload ?? ''));
    listener = client;
    await client.connect();
    for (const ch of listeners.keys()) await client.query(`listen ${pg.escapeIdentifier(ch)}`);
  }
  const retryLater = () => {
    if (!closed) setTimeout(() => openListener().catch(retryLater), 3000);
  };

  return {
    async tx(fn) {
      const client = await pool.connect();
      const sql: Sql = async (text, params) => (await client.query(text, params as any[])).rows as any;
      let broken: Error | undefined;
      try {
        await client.query('begin');
        const out = await fn(sql);
        await client.query('commit');
        return out;
      } catch (e) {
        await client.query('rollback').catch((err) => {
          broken = err;
        });
        throw e;
      } finally {
        client.release(broken);
      }
    },
    async exec(script) {
      await pool.query(script);
    },
    async listen(channel, onMessage) {
      listeners.set(channel, onMessage);
      if (listener) await listener.query(`listen ${pg.escapeIdentifier(channel)}`);
      else await openListener();
    },
    async close() {
      closed = true;
      await listener?.end();
      await pool.end();
    },
  };
}
