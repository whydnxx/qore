import { z } from 'zod';
import {
  ApiError,
  endpoint,
  invalid,
  numberParams,
  person,
  projectParams,
  text,
  findProject,
  writableProject,
  type Module,
} from '../../kernel.ts';
import { connections, providerOf } from './providers/index.ts';
import { checkCoverage, draftCases, explainFailure, improveCase, summariseRun } from './tasks.ts';
import type { AiModels, AiStatus } from '@qore/shared/ai';
import { AiError } from './providers/base.ts';
import { aiConnection, monthTokens, own, running, settings, start, STOPPED } from './runner.ts';
const idParams = z.object({ id: z.uuid() });
const notes = text(2000).default('');
let swept = 0;

export default {
  name: 'ai',
  connections,
  endpoints: [
    endpoint({
      method: 'get',
      path: '/ai',
      tag: 'AI',
      summary: 'See whether AI can be used, and which model answers',
      perm: 'view',
      async handle(c): Promise<AiStatus> {
        const s = await settings(c);
        const [conn] = s.connectionId
          ? await c.sql(`select name from connections where id = $1`, [s.connectionId])
          : [];
        return {
          enabled: s.enabled,
          ready: s.enabled && !!conn && !!s.model,
          service: conn?.name ?? null,
          model: s.model,
        };
      },
    }),
    endpoint({
      method: 'get',
      path: '/ai/settings',
      tag: 'AI',
      summary: 'Get the AI settings',
      perm: 'integrations:write',
      handle: settings,
    }),
    endpoint({
      method: 'patch',
      path: '/ai/settings',
      tag: 'AI',
      summary: 'Turn AI on or off, and choose the model, language and monthly limit',
      perm: 'integrations:write',
      body: z
        .object({
          enabled: z.boolean(),
          connectionId: z.uuid().nullable(),
          model: text(200)
            .nullable()
            .transform((s) => s || null),
          language: text(60).regex(/^[\p{L}\p{M} ()-]*$/u, 'Enter the name of a language.'),
          monthlyTokenLimit: z
            .number()
            .int()
            .min(1000, 'Enter at least 1,000, or leave it empty.')
            .max(1e12)
            .nullable(),
        })
        .partial(),
      async handle(c) {
        const old = await settings(c),
          s = { ...old, ...c.body };
        if (s.connectionId && c.body.model === null) throw invalid('Choose a model.', { model: 'Choose a model.' });
        if (c.body.connectionId) await aiConnection(c, c.body.connectionId);
        if (s.connectionId !== old.connectionId && c.body.model === undefined) s.model = null;
        await c.sql(
          `insert into ai_settings (workspace_id, enabled, connection_id, model, language, monthly_token_limit) values ($1,$2,$3,$4,$5,$6)
           on conflict (workspace_id) do update set enabled = excluded.enabled, connection_id = excluded.connection_id, model = excluded.model, language = excluded.language, monthly_token_limit = excluded.monthly_token_limit, updated_at = now()`,
          [c.workspaceId, s.enabled, s.connectionId, s.model, s.language, s.monthlyTokenLimit],
        );
        await c.record({
          event: 'ai.updated',
          summary: s.enabled === old.enabled ? 'changed the AI settings' : `turned AI ${s.enabled ? 'on' : 'off'}`,
          type: 'workspace',
        });
        return settings(c);
      },
    }),
    endpoint({
      method: 'get',
      path: '/ai/connections/{id}/models',
      tag: 'AI',
      summary: 'List the models a connection offers, asked from the service itself',
      perm: 'integrations:write',
      params: idParams,
      async handle(c) {
        const conn = await aiConnection(c, c.params.id);
        return async (): Promise<AiModels> => {
          const p = providerOf(conn);
          try {
            const models = await p.models(c.env, conn);
            return { models, suggested: p.suggested.find((s) => models.some((m) => m.id === s)) ?? null };
          } catch (e) {
            throw e instanceof AiError ? new ApiError(502, 'ai_service', e.message) : e;
          }
        };
      },
    }),
    endpoint({
      method: 'get',
      path: '/ai/usage',
      tag: 'AI',
      summary: 'See how much AI was used, and by whom',
      perm: 'integrations:write',
      query: z.object({ days: z.coerce.number().int().min(1).max(366).default(30) }),
      async handle(c) {
        const since = `a.created_at > now() - make_interval(days => $1)`,
          tokens = `coalesce(sum(input_tokens::bigint + output_tokens), 0)::float8 as tokens`,
          d = [c.query.days];
        const [all] = await c.sql(
          `select count(*)::int as requests, coalesce(sum(input_tokens), 0)::float8 as "inputTokens", coalesce(sum(output_tokens), 0)::float8 as "outputTokens" from ai_requests a where ${since}`,
          d,
        );
        return {
          days: c.query.days,
          ...all,
          monthTokens: await monthTokens(c),
          byKind: await c.sql(
            `select kind, count(*)::int as requests, ${tokens} from ai_requests a where ${since} group by kind order by tokens desc`,
            d,
          ),
          byPerson: await c.sql(
            `select coalesce(u.name, a.via || ' (API)', 'Unknown') as name, count(*)::int as requests, ${tokens} from ai_requests a left join users u on u.id = a.created_by where ${since} group by 1 order by tokens desc limit 50`,
            d,
          ),
          recent: await c.sql(
            `select id, kind, status, subject, ${person('created_by')} as by, via, service, model, input_tokens as "inputTokens", output_tokens as "outputTokens", error, created_at as at from ai_requests a where ${since} order by created_at desc limit 50`,
            d,
          ),
        };
      },
    }),
    endpoint({
      method: 'get',
      path: '/ai/requests/{id}',
      tag: 'AI',
      summary: 'Get one of your AI requests. Ask again until its status is not "running". Results are kept for 7 days',
      perm: 'view',
      params: idParams,
      handle: own,
    }),
    endpoint({
      method: 'delete',
      path: '/ai/requests/{id}',
      tag: 'AI',
      summary: 'Stop one of your AI requests',
      perm: 'view',
      params: idParams,
      async handle(c) {
        await own(c);
        await c.sql(
          `update ai_requests set status = 'stopped', finished_at = now() where id = $1 and status = 'running'`,
          [c.params.id],
        );
        return async () => running.get(c.params.id)?.abort(STOPPED);
      },
    }),
    endpoint({
      method: 'post',
      path: '/projects/{project}/ai/cases',
      tag: 'AI',
      summary: 'Draft test cases from a requirement. Nothing is saved until you create the cases',
      perm: 'cases:write',
      params: projectParams,
      body: z.object({
        source: z
          .string()
          .trim()
          .min(10, 'Paste a requirement or a story, at least a sentence.')
          .max(60_000, 'Keep it under 60,000 characters.'),
        notes,
        suiteId: z.uuid().nullable().default(null),
        count: z.number().int().min(1).max(20).default(8),
      }),
      async handle(c) {
        const p = await writableProject(c, c.params.project);
        return start(c, p.id, () => draftCases(c, p, c.body));
      },
    }),
    endpoint({
      method: 'post',
      path: '/projects/{project}/ai/improve',
      tag: 'AI',
      summary: 'Suggest a clearer, more complete version of a case',
      perm: 'cases:write',
      params: projectParams,
      body: z.object({
        title: text(300),
        description: text(20_000).default(''),
        preconditions: text(20_000).default(''),
        steps: z
          .array(z.object({ action: text(5000), expected: text(5000).default('') }))
          .max(200)
          .default([]),
        notes,
        number: z.number().int().optional().describe('The case it belongs to, for the usage log'),
      }),
      async handle(c) {
        const p = await writableProject(c, c.params.project);
        if (!c.body.title && !c.body.steps.some((s) => s.action))
          throw invalid('Give the case a title or a step first.');
        return start(c, p.id, () => improveCase(p, c.body));
      },
    }),
    endpoint({
      method: 'post',
      path: '/projects/{project}/ai/coverage',
      tag: 'AI',
      summary: 'Find gaps and likely duplicates in a suite, or in the whole project',
      perm: 'cases:write',
      params: projectParams,
      body: z.object({ suiteId: z.uuid().nullable().default(null), notes }),
      async handle(c) {
        const p = await writableProject(c, c.params.project);
        return start(c, p.id, () => checkCoverage(c, p, c.body));
      },
    }),
    endpoint({
      method: 'post',
      path: '/projects/{project}/runs/{number}/cases/{case}/ai/failure',
      tag: 'AI',
      summary: 'Explain a failed or blocked case, and draft the defect',
      perm: 'defects:write',
      params: numberParams.extend({ case: z.coerce.number().int().positive() }),
      query: z.object({ variant: z.coerce.number().int().optional() }),
      async handle(c) {
        const p = await writableProject(c, c.params.project);
        return start(c, p.id, () => explainFailure(c, p, c.params.number, c.params.case, c.query.variant));
      },
    }),
    endpoint({
      method: 'post',
      path: '/projects/{project}/runs/{number}/ai/summary',
      tag: 'AI',
      summary: 'Summarise a run for people who decide about a release',
      perm: 'comment',
      params: numberParams,
      async handle(c) {
        const p = await findProject(c, c.params.project);
        return start(c, p.id, () => summariseRun(c, p, c.params.number));
      },
    }),
  ],
  async tick(env) {
    if (Date.now() - swept < 60_000) return;
    swept = Date.now();
    await env.db.tx(async (sql) => {
      // A server that stopped halfway can't finish its requests, and nobody else will.
      await sql(
        `update ai_requests set status = 'failed', finished_at = now(), error = 'The server restarted before this was finished. Try again.' where status = 'running' and created_at < now() - interval '15 minutes'`,
      );
      // The log stays. The text people sent and got back does not need to.
      await sql(
        `update ai_requests set result = null where result is not null and created_at < now() - interval '7 days'`,
      );
    });
  },
} satisfies Module;
