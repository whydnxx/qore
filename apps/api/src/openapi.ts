import { z } from 'zod';
import { modules } from './modules/index.ts';
import { PERMISSIONS } from '@qore/shared/permissions';

const schema = (s: z.ZodType) => z.toJSONSchema(s, { io: 'input', unrepresentable: 'any' }) as any;
/** Built from the endpoint definitions, so the reference can't drift from what the server accepts. */
export function openapi(publicUrl: string) {
  const paths: Record<string, any> = {};
  for (const m of modules)
    for (const e of m.endpoints) {
      const from = (s: z.ZodType | undefined, where: string) => {
        if (!s) return [];
        const j = schema(s);
        return Object.entries(j.properties ?? {}).map(([name, sc]) => ({
          name,
          in: where,
          required: where === 'path' || (j.required ?? []).includes(name),
          schema: sc,
        }));
      };
      (paths[e.path] ??= {})[e.method] = {
        tags: [e.tag],
        summary: e.summary,
        description: `Needs the "${PERMISSIONS[e.perm].label}" permission.`,
        parameters: [...from(e.params, 'path'), ...from(e.query, 'query')],
        ...(e.body
          ? { requestBody: { required: true, content: { 'application/json': { schema: schema(e.body) } } } }
          : e.rawBody
            ? {
                requestBody: {
                  required: true,
                  content: { [e.rawBody]: { schema: { type: 'string', format: 'binary' } } },
                },
              }
            : {}),
        responses: {
          [e.method === 'post' ? '201' : '200']: { description: 'Done' },
          default: {
            description: 'Error',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } },
          },
        },
      };
    }
  return {
    openapi: '3.1.0',
    info: {
      title: 'QORE API',
      version: '1',
      description: 'Send an API token as "Authorization: Bearer qore_…". A token belongs to one workspace.',
    },
    servers: [{ url: `${publicUrl}/api/v1` }],
    security: [{ token: [] }],
    paths,
    components: {
      securitySchemes: { token: { type: 'http', scheme: 'bearer' } },
      schemas: {
        Error: {
          type: 'object',
          properties: {
            error: {
              type: 'object',
              properties: {
                code: { type: 'string' },
                message: { type: 'string' },
                fields: { type: 'object', additionalProperties: { type: 'string' } },
              },
            },
          },
        },
      },
    },
  };
}
