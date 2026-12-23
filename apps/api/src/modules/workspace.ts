import { z } from 'zod';
import { proofOf } from '../auth.ts';
import { ApiError, conflict, endpoint, invalid, notFound, person, type Ctx, type Module } from '../kernel.ts';
import { randomToken, sha256 } from '../crypto.ts';
import { throttle } from '../throttle.ts';
import { ROLES, outranks, type Role } from '@qore/shared/permissions';
import type { Workflow } from '@qore/shared/types';

const role = z.enum(ROLES);
const idParams = z.object({ id: z.uuid() });
const mayGrant = (c: Ctx, r: Role) => {
  if (!outranks(c.actor.role, r)) throw new ApiError(403, 'not_allowed', `Only an owner can manage owners.`);
};
const byPerson = (c: Ctx) => {
  if (!c.actor.userId) throw new ApiError(403, 'not_allowed', 'An API token cannot do this. Sign in as a person.');
};
const oneLine = (s: string) => s.replace(/[\p{Cc}\p{Zl}\p{Zp}]+/gu, ' ');
/** Takes back the tokens and invitations a person made: all of them, or those that reach further than their new role. */
async function takeBack(c: Ctx, userId: string, above?: Role) {
  const roles = above ? ROLES.slice(0, ROLES.indexOf(above)) : ROLES;
  await c.sql(`delete from invites where invited_by = $1 and role = any($2)`, [userId, roles]);
  const n = (
    await c.sql(`delete from api_tokens where created_by = $1 and role = any($2) returning id`, [userId, roles])
  ).length;
  return n ? `, which revoked ${n} API token${n > 1 ? 's' : ''}` : '';
}
async function keepAnOwner(c: Ctx) {
  // Lock the owners first, so two owners stepping down at once can't both succeed.
  const owners = await c.sql(`select user_id from members where role = 'owner' and removed_at is null for update`);
  return (userId: string) => {
    if (owners.length === 1 && owners[0].user_id === userId)
      throw conflict('A workspace needs at least one owner. Make someone else an owner first.');
  };
}

const workflowBody = z.object({
  statuses: z
    .array(
      z.object({
        key: z.string().regex(/^[a-z0-9_]{1,40}$/),
        label: z.string().trim().min(1, 'Name every status.').max(40),
        category: z.enum(['open', 'active', 'done']),
      }),
    )
    .min(2, 'Keep at least two statuses.')
    .max(20),
  transitions: z.record(z.string(), z.array(z.string())),
});
export async function workflow(c: Ctx, entity: 'case' | 'defect'): Promise<Workflow> {
  return (await c.sql(`select definition from workflows where entity = $1`, [entity]))[0].definition;
}
/** Refuses a status the workflow lacks, or a move it does not allow. */
export async function checkMove(c: Ctx, entity: 'case' | 'defect', from: string | null, to: string) {
  const w = await workflow(c, entity),
    name = (k: string) => w.statuses.find((s) => s.key === k)?.label ?? k;
  if (!w.statuses.some((s) => s.key === to))
    throw invalid(`There is no status "${to}".`, { status: 'Choose a status from the workflow.' });
  if (from && from !== to && !w.transitions[from]?.includes(to))
    throw invalid(`The workflow does not allow ${name(from)} to become ${name(to)}.`, {
      status: `Cannot move here from ${name(from)}.`,
    });
}

export default {
  name: 'workspace',
  endpoints: [
    endpoint({
      method: 'get',
      path: '/workspace',
      tag: 'Workspace',
      summary: 'Get the workspace',
      perm: 'view',
      handle: async (c) => (await c.sql(`select id, slug, name from workspaces`))[0],
    }),
    endpoint({
      method: 'patch',
      path: '/workspace',
      tag: 'Workspace',
      summary: 'Rename the workspace',
      perm: 'members:write',
      body: z.object({ name: z.string().trim().min(1).max(80) }),
      async handle(c) {
        await c.sql(`update workspaces set name = $1`, [c.body.name]);
        await c.record({
          event: 'workspace.updated',
          summary: `renamed the workspace to ${c.body.name}`,
          type: 'workspace',
        });
      },
    }),
    endpoint({
      method: 'delete',
      path: '/workspace',
      tag: 'Workspace',
      summary: 'Delete the workspace and everything in it',
      perm: 'workspace:delete',
      query: z.object({ confirm: z.string() }),
      async handle(c) {
        byPerson(c);
        const [w] = await c.sql(`select slug from workspaces`);
        if (c.query.confirm !== w.slug) throw invalid('Type the workspace address to confirm.');
        await c.sql(`delete from workspaces where id = $1`, [c.workspaceId]);
      },
    }),

    endpoint({
      method: 'get',
      path: '/members',
      tag: 'Members',
      summary: 'List members',
      perm: 'view',
      handle: (c) =>
        c.sql(
          `select u.id, u.name, u.email, m.role, m.joined_at as "joinedAt" from members m join users u on u.id = m.user_id where m.removed_at is null order by array_position(array['owner','admin','lead','tester','viewer'], m.role), u.name`,
        ),
    }),
    endpoint({
      method: 'patch',
      path: '/members/{id}',
      tag: 'Members',
      summary: "Change a member's role",
      perm: 'members:write',
      params: idParams,
      body: z.object({ role }),
      async handle(c) {
        const guard = await keepAnOwner(c);
        const [m] = await c.sql(
          `select m.role, u.name from members m join users u on u.id = m.user_id where m.user_id = $1 and m.removed_at is null`,
          [c.params.id],
        );
        if (!m) throw notFound('That member');
        mayGrant(c, m.role);
        mayGrant(c, c.body.role);
        if (c.body.role !== 'owner') guard(c.params.id);
        await c.sql(`update members set role = $2 where user_id = $1`, [c.params.id, c.body.role]);
        const revoked = await takeBack(c, c.params.id, c.body.role);
        await c.record({
          event: 'member.updated',
          summary: `made ${m.name} ${c.body.role === 'viewer' || c.body.role === 'tester' || c.body.role === 'lead' ? 'a' : 'an'} ${c.body.role}${revoked}`,
          type: 'member',
          ref: c.params.id,
        });
      },
    }),
    endpoint({
      method: 'delete',
      path: '/members/{id}',
      tag: 'Members',
      summary: 'Remove a member',
      perm: 'members:write',
      params: idParams,
      async handle(c) {
        const guard = await keepAnOwner(c);
        const [m] = await c.sql(
          `select m.role, u.name from members m join users u on u.id = m.user_id where m.user_id = $1 and m.removed_at is null`,
          [c.params.id],
        );
        if (!m) throw notFound('That member');
        mayGrant(c, m.role);
        guard(c.params.id);
        await c.sql(`update members set removed_at = now() where user_id = $1`, [c.params.id]);
        const revoked = await takeBack(c, c.params.id);
        await c.record({
          event: 'member.removed',
          summary: `removed ${m.name}${revoked}`,
          type: 'member',
          ref: c.params.id,
        });
      },
    }),

    endpoint({
      method: 'get',
      path: '/invites',
      tag: 'Members',
      summary: 'List open invitations',
      perm: 'members:write',
      handle: (c) =>
        c.sql(
          `select id, email, role, expires_at as "expiresAt", ${person('invited_by')} as by from invites where expires_at > now() order by created_at desc`,
        ),
    }),
    endpoint({
      method: 'post',
      path: '/invites',
      tag: 'Members',
      summary: 'Invite someone by email',
      perm: 'members:write',
      body: z.object({ email: z.string().trim().toLowerCase().pipe(z.email('Enter an email address.')), role }),
      async handle(c) {
        mayGrant(c, c.body.role);
        if (
          (
            await c.sql(
              `select 1 from members m join users u on u.id = m.user_id where u.email = $1 and m.removed_at is null`,
              [c.body.email],
            )
          ).length
        )
          throw conflict('That person is already in this workspace.');
        if (c.env.mail) {
          throttle(`invite to ${c.body.email}`);
          throttle(`invites by ${c.actor.userId ?? c.workspaceId}`, 50);
        }
        const token = randomToken();
        for (const old of await c.sql(`select role from invites where email = $1 for update`, [c.body.email]))
          mayGrant(c, old.role);
        await c.sql(`delete from invites where email = $1`, [c.body.email]);
        const [i] = await c.sql(
          `insert into invites (workspace_id, email, role, token_hash, invited_by, expires_at) values ($1,$2,$3,$4,$5, now() + interval '7 days') returning id, email, role, expires_at as "expiresAt"`,
          [c.workspaceId, c.body.email, c.body.role, await sha256(token), c.actor.userId ?? c.actor.token?.madeBy],
        );
        await c.record({ event: 'member.invited', summary: `invited ${c.body.email}`, type: 'member' });
        // Shown once: only its hash is stored.
        const url = `${c.env.publicUrl}/invite/${token}`,
          { mail } = c.env,
          [w] = await c.sql(`select name from workspaces`);
        return async () => {
          // Only the mail proves the address. The link that the sender sees does not, so it can't tell who has an account.
          const proof = mail && (await c.env.db.tx((sql) => proofOf(sql, i.email, 7)));
          const mailed = mail
            ? await mail({
                to: i.email,
                subject: `Invitation to a QORE workspace: ${oneLine(w.name)}`,
                // Names are free text from people the reader may not know, so they stand apart from QORE's own words.
                text: `You are invited to a workspace on QORE, as ${i.role}.\n\nWorkspace: ${oneLine(w.name)}\nInvited by: ${oneLine(c.actor.name)}\n\nOpen this link within 7 days to join:\n\n${url}/${proof}\n\nIf you do not know this person, ignore this message.`,
              }).then(
                () => true,
                (e) => (console.error('invitation mail:', (e as Error).message), false),
              )
            : false;
          return { ...i, url, mailed };
        };
      },
    }),
    endpoint({
      method: 'delete',
      path: '/invites/{id}',
      tag: 'Members',
      summary: 'Cancel an invitation',
      perm: 'members:write',
      params: idParams,
      async handle(c) {
        const [i] = await c.sql(`select email, role from invites where id = $1 for update`, [c.params.id]);
        if (!i) throw notFound('That invitation');
        mayGrant(c, i.role);
        await c.sql(`delete from invites where id = $1`, [c.params.id]);
        await c.record({
          event: 'member.uninvited',
          summary: `cancelled the invitation for ${i.email}`,
          type: 'member',
        });
      },
    }),

    endpoint({
      method: 'get',
      path: '/tokens',
      tag: 'API tokens',
      summary: 'List API tokens',
      perm: 'integrations:write',
      handle: (c) =>
        c.sql(
          `select id, name, prefix, role, last_used_at as "lastUsedAt", created_at as "createdAt", ${person('created_by')} as by from api_tokens order by created_at desc`,
        ),
    }),
    endpoint({
      method: 'post',
      path: '/tokens',
      tag: 'API tokens',
      summary: 'Create an API token',
      perm: 'integrations:write',
      body: z.object({
        name: z.string().trim().min(1, 'Name the token.').max(80),
        role: z.enum(['admin', 'lead', 'tester', 'viewer']),
      }),
      async handle(c) {
        byPerson(c);
        const token = randomToken('qore_');
        const [t] = await c.sql(
          `insert into api_tokens (workspace_id, name, prefix, token_hash, role, created_by) values ($1,$2,$3,$4,$5,$6) returning id, name, prefix, role, created_at as "createdAt"`,
          [c.workspaceId, c.body.name, token.slice(0, 11), await sha256(token), c.body.role, c.actor.userId],
        );
        await c.record({ event: 'token.created', summary: `created the API token ${c.body.name}`, type: 'token' });
        return { ...t, lastUsedAt: null, token };
      },
    }),
    endpoint({
      method: 'delete',
      path: '/tokens/{id}',
      tag: 'API tokens',
      summary: 'Revoke an API token',
      perm: 'integrations:write',
      params: idParams,
      async handle(c) {
        const [t] = await c.sql(`delete from api_tokens where id = $1 returning name`, [c.params.id]);
        if (!t) throw notFound('That token');
        await c.record({ event: 'token.revoked', summary: `revoked the API token ${t.name}`, type: 'token' });
      },
    }),

    endpoint({
      method: 'get',
      path: '/workflows',
      tag: 'Workflows',
      summary: 'Get the case and defect workflows',
      perm: 'view',
      async handle(c) {
        return Object.fromEntries(
          (await c.sql(`select entity, definition from workflows`)).map((r) => [r.entity, r.definition]),
        );
      },
    }),
    endpoint({
      method: 'get',
      path: '/workflows/counts',
      tag: 'Workflows',
      summary: 'Count the cases and defects in each status',
      perm: 'view',
      async handle(c) {
        const out: Record<'case' | 'defect', Record<string, number>> = { case: {}, defect: {} };
        for (const r of await c.sql(
          `select 'case' as entity, status, count(*)::int as n from cases where deleted_at is null group by status
          union all select 'defect', status, count(*)::int from defects group by status`,
        ))
          out[r.entity as 'case' | 'defect'][r.status] = r.n;
        return out;
      },
    }),
    endpoint({
      method: 'put',
      path: '/workflows/{entity}',
      tag: 'Workflows',
      summary: 'Replace a workflow',
      perm: 'workflows:write',
      params: z.object({ entity: z.enum(['case', 'defect']) }),
      body: workflowBody,
      async handle(c) {
        const keys = c.body.statuses.map((s) => s.key);
        if (new Set(keys).size !== keys.length) throw invalid('Two statuses share a key.');
        if (!c.body.statuses.some((s) => s.category === 'done')) throw invalid('Mark at least one status as done.');
        const table = c.params.entity === 'case' ? 'cases where deleted_at is null and' : 'defects where';
        const [stuck] = await c.sql(
          `select status, count(*)::int as n from ${table} status <> all($1) group by 1 limit 1`,
          [keys],
        );
        if (stuck)
          throw conflict(
            `${stuck.n} ${c.params.entity}${stuck.n === 1 ? ' is' : 's are'} still in "${stuck.status}". Move ${stuck.n === 1 ? 'it' : 'them'} before removing that status.`,
          );
        const transitions = Object.fromEntries(
          keys.map((k) => [k, [...new Set(c.body.transitions[k] ?? [])].filter((t) => t !== k && keys.includes(t))]),
        );
        const def = { statuses: c.body.statuses, transitions };
        await c.sql(`update workflows set definition = $2 where entity = $1`, [c.params.entity, JSON.stringify(def)]);
        await c.record({
          event: 'workflow.updated',
          summary: `changed the ${c.params.entity} workflow`,
          type: 'workflow',
          ref: c.params.entity,
        });
        return def;
      },
    }),
  ],
} satisfies Module;
