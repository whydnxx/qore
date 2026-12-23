import { z } from 'zod';
import type { Sql } from '../db/database.ts';
import { decryptSecret, encryptSecret } from '../crypto.ts';
import {
  endpoint,
  invalid,
  notFound,
  patch,
  registry,
  type ConnectionType,
  type Ctx,
  type Env,
  type Module,
  type OpenConnection,
} from '../kernel.ts';
import type { ConnectionField, ConnectionKind } from '@qore/shared/types';
import { can } from '@qore/shared/permissions';

const types = (): ConnectionType[] => registry.flatMap((m) => m.connections ?? []);
const typeOf = (kind: string) => types().find((t) => t.kind === kind);
const cols = `id, kind, name, config, last_error as "lastError", checked_at as "checkedAt", created_at as "createdAt"`;
const context = (id: string) => `connection:${id}`;
const idParams = z.object({ id: z.uuid() });
const values = z.record(z.string(), z.string().trim().max(10_000));
type Row = { id: string; kind: string; name: string; config: Record<string, string>; secrets: string | null };

/** The connection with its secrets readable, for calling the service. Never return this from an endpoint. */
export async function openConnection(sql: Sql, env: Env, id: string): Promise<OpenConnection> {
  const [r] = await sql(`select id, kind, name, config, secrets from connections where id = $1`, [id]);
  if (!r) throw notFound('That connection');
  return open(env, r as Row);
}
export async function openConnections(sql: Sql, env: Env, kinds: string[]): Promise<OpenConnection[]> {
  const rows = await sql(
    `select id, kind, name, config, secrets from connections where kind = any($1) order by created_at`,
    [kinds],
  );
  return Promise.all(rows.map((r) => open(env, r as Row)));
}
const open = async (env: Env, r: Row): Promise<OpenConnection> => ({
  id: r.id,
  kind: r.kind,
  name: r.name,
  config: r.config,
  secrets: r.secrets ? JSON.parse(await decryptSecret(r.secrets, env.secret, context(r.id))) : {},
});
/** Remembers whether the last call worked, so settings can show a connection that needs attention. */
export const noteConnection = (sql: Sql, id: string, error: string | null) =>
  sql(`update connections set last_error = $2, checked_at = now() where id = $1`, [id, error?.slice(0, 500) ?? null]);

/** Splits what was typed into config and secrets, and checks both against the kind's fields. */
function check(fields: ConnectionField[], given: Record<string, string>, kept: Record<string, string> = {}) {
  const config: Record<string, string> = {},
    secrets: Record<string, string> = {},
    problems: Record<string, string> = {};
  for (const f of fields) {
    let v = given[f.name] ?? (f.type === 'secret' ? undefined : kept[f.name]) ?? '';
    if (!v && f.type === 'secret') v = kept[f.name] ?? '';
    if (!v) {
      if (!f.optional) problems[f.name] = `Enter the ${f.label.toLowerCase()}.`;
      continue;
    }
    if (f.type === 'url') {
      const u = URL.canParse(v) ? new URL(v) : null;
      if (!u || !/^https?:$/.test(u.protocol) || u.username || u.password)
        problems[f.name] = 'Enter a web address that starts with https://.';
      v = v.replace(/\/+$/, '');
    }
    if (f.type === 'number' && !Number.isFinite(Number(v))) problems[f.name] = 'Enter a number.';
    if (f.type === 'select' && !f.options?.some((o) => o.value === v)) problems[f.name] = 'Choose one of the options.';
    (f.type === 'secret' ? secrets : config)[f.name] = v;
  }
  if (Object.keys(problems).length) throw invalid('Check the highlighted fields.', problems);
  return { config, secrets };
}
const withoutPrivate = (r: Row) =>
  Object.fromEntries(
    Object.entries(r.config).filter(([k]) => !typeOf(r.kind)?.fields.find((f) => f.name === k)?.adminOnly),
  );
async function shown(c: Ctx, id: string) {
  const [r] = await c.sql(`select ${cols}, secrets from connections where id = $1`, [id]);
  if (!r) throw notFound('That connection');
  return { ...r, secrets: Object.keys((await open(c.env, r as Row)).secrets) };
}
const saved = async (c: Ctx, id: string, secrets: Record<string, string>) =>
  Object.keys(secrets).length ? encryptSecret(JSON.stringify(secrets), c.env.secret, context(id)) : null;

export default {
  name: 'connections',
  endpoints: [
    endpoint({
      method: 'get',
      path: '/connection-kinds',
      tag: 'Connections',
      summary: 'List the services QORE can connect to, and the fields each one needs',
      perm: 'view',
      query: z.object({ group: z.enum(['ai', 'tools']).optional() }),
      handle: async (c) =>
        types()
          .filter((t) => !c.query.group || t.group === c.query.group)
          .map(({ kind, group, label, about, fields }): ConnectionKind => ({ kind, group, label, about, fields })),
    }),
    endpoint({
      method: 'get',
      path: '/connections',
      tag: 'Connections',
      summary: 'List connections. Secrets are never included',
      perm: 'view',
      query: z.object({ group: z.enum(['ai', 'tools']).optional() }),
      async handle(c) {
        const kinds = types().filter((t) => !c.query.group || t.group === c.query.group);
        const rows = await c.sql(`select ${cols}, secrets from connections where kind = any($1) order by created_at`, [
          kinds.map((t) => t.kind),
        ]);
        const all = can(c.actor.role, 'integrations:write');
        return Promise.all(
          rows.map(async (r) => ({
            ...r,
            config: all ? r.config : withoutPrivate(r as Row),
            secrets: Object.keys((await open(c.env, r as Row)).secrets),
          })),
        );
      },
    }),
    endpoint({
      method: 'post',
      path: '/connections',
      tag: 'Connections',
      summary: 'Connect a service',
      perm: 'integrations:write',
      body: z.object({ kind: z.string(), name: z.string().trim().max(100).optional(), values }),
      async handle(c) {
        const t = typeOf(c.body.kind);
        if (!t) throw invalid('QORE does not know that kind of connection.');
        const { config, secrets } = check(t.fields, c.body.values),
          id = crypto.randomUUID(),
          name = c.body.name || t.label;
        await c.sql(
          `insert into connections (workspace_id, id, kind, name, config, secrets, created_by) values ($1,$2,$3,$4,$5,$6,$7)`,
          [c.workspaceId, id, t.kind, name, JSON.stringify(config), await saved(c, id, secrets), c.actor.userId],
        );
        await c.record({ event: 'connection.created', summary: `connected ${name}`, type: 'connection', ref: id });
        return shown(c, id);
      },
    }),
    endpoint({
      method: 'patch',
      path: '/connections/{id}',
      tag: 'Connections',
      summary: 'Edit a connection. Leave a secret out to keep the saved one',
      perm: 'integrations:write',
      params: idParams,
      body: z.object({ name: z.string().trim().min(1).max(100).optional(), values: values.optional() }),
      async handle(c) {
        const old = await openConnection(c.sql, c.env, c.params.id),
          t = typeOf(old.kind);
        if (!t) throw notFound('That connection');
        let next: { config?: string; secrets?: string | null } = {};
        if (c.body.values) {
          const { config, secrets } = check(t.fields, c.body.values, { ...old.config, ...old.secrets });
          // Otherwise anyone who can edit a connection could point it at their own server and read the saved secret there.
          const moved = t.fields.some((f) => f.type === 'url' && (config[f.name] ?? '') !== (old.config[f.name] ?? '')),
            missing = t.fields.filter((f) => f.type === 'secret' && old.secrets[f.name] && !c.body.values![f.name]);
          if (moved && missing.length)
            throw invalid(
              'The address changed, so enter the secret again.',
              Object.fromEntries(
                missing.map((f) => [f.name, `Enter the ${f.label.toLowerCase()} for the new address.`]),
              ),
            );
          next = { config: JSON.stringify(config), secrets: await saved(c, old.id, secrets) };
        }
        const u = patch({ name: c.body.name, ...next, ...(c.body.values && { last_error: null, checked_at: null }) });
        await c.sql(`update connections set ${u.set} where id = $1`, [old.id, ...u.values]);
        await c.record({
          event: 'connection.updated',
          summary: `changed the ${c.body.name ?? old.name} connection`,
          type: 'connection',
          ref: old.id,
        });
        return shown(c, old.id);
      },
    }),
    endpoint({
      method: 'delete',
      path: '/connections/{id}',
      tag: 'Connections',
      summary: 'Disconnect a service and delete its credentials',
      perm: 'integrations:write',
      params: idParams,
      async handle(c) {
        const [r] = await c.sql(`delete from connections where id = $1 returning name`, [c.params.id]);
        if (!r) throw notFound('That connection');
        await c.record({
          event: 'connection.deleted',
          summary: `disconnected ${r.name}`,
          type: 'connection',
          ref: c.params.id,
        });
      },
    }),
    endpoint({
      method: 'post',
      path: '/connections/{id}/test',
      tag: 'Connections',
      summary: 'Check that a connection works',
      perm: 'integrations:write',
      params: idParams,
      async handle(c) {
        const conn = await openConnection(c.sql, c.env, c.params.id),
          t = typeOf(conn.kind);
        if (!t) throw notFound('That connection');
        return async () => {
          const error = await t.test(c.env, conn).then(
            () => null,
            (e) => (e as Error).message || 'It could not be reached.',
          );
          await c.again((c2) => noteConnection(c2.sql, conn.id, error));
          return { ok: !error, error };
        };
      },
    }),
  ],
} satisfies Module;
