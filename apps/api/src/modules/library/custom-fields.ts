import { z } from 'zod';
import { endpoint, findProject, invalid, notFound, patch, text, writableProject, type Ctx } from '../../kernel.ts';
import { FIELD_TYPES, type CustomField, type FieldType } from '@qore/shared/library';

const idParams = z.object({ id: z.uuid() });
const fieldCols = `f.id, f.name, f.type, f.options, f.required, f.hint, (select key from projects p where p.id = f.project_id) as "projectKey",
  (select count(*)::int from cases k where k.deleted_at is null and k.custom ? f.id::text) as used`;
const fieldName = z.string().trim().min(1, 'Enter a name.').max(60);
const options = z
  .array(z.object({ id: z.string().max(40).optional().describe('Leave out for a new option'), label: text(100) }))
  .max(100)
  .transform((l) => l.filter((o) => o.label));
const isChoice = (t: FieldType) => t === 'choice' || t === 'choices';
async function getField(c: Ctx, id: string): Promise<CustomField> {
  const [f] = await c.sql<CustomField>(`select ${fieldCols} from custom_fields f where f.id = $1`, [id]);
  if (!f) throw notFound('That custom field');
  return f;
}
/** Two fields a case would show side by side cannot share a name: imports and the API find fields by it. */
async function freeName(c: Ctx, name: string, projectId: string | null, self: string | null) {
  const [x] = await c.sql(
    `select 1 from custom_fields where lower(name) = lower($1) and id is distinct from $2::uuid and (project_id is null or $3::uuid is null or project_id = $3)`,
    [name, self, projectId],
  );
  if (x) throw invalid(`There is already a field called ${name}.`, { name: 'Use another name.' });
}
function checkOptions(type: FieldType, given: { id?: string; label: string }[], kept: { id: string }[] = []) {
  if (!isChoice(type)) return [];
  if (!given.length) throw invalid('Add at least one option.', { options: 'Add at least one option.' });
  if (new Set(given.map((o) => o.label.toLowerCase())).size !== given.length)
    throw invalid('Two options are the same.', { options: 'Two options are the same.' });
  const seen = new Set<string>();
  return given.map((o) => {
    const id = o.id && kept.some((k) => k.id === o.id) && !seen.has(o.id) ? o.id : crypto.randomUUID().slice(0, 8);
    seen.add(id);
    return { id, label: o.label };
  });
}

/** Fields a workspace adds to its test cases. */
export const customFields = [
  endpoint({
    method: 'get',
    path: '/custom-fields',
    tag: 'Custom fields',
    summary: 'List custom fields',
    perm: 'view',
    query: z.object({
      project: z.string().toUpperCase().optional().describe("Only the fields on this project's cases"),
    }),
    async handle(c) {
      const p = c.query.project ? await findProject(c, c.query.project) : null;
      return c.sql(
        `select ${fieldCols} from custom_fields f where $1::uuid is null or f.project_id is null or f.project_id = $1 order by f.project_id nulls first, f.position, f.created_at`,
        [p?.id ?? null],
      );
    },
  }),
  endpoint({
    method: 'post',
    path: '/custom-fields',
    tag: 'Custom fields',
    summary: 'Add a custom field to test cases',
    perm: 'workflows:write',
    body: z.object({
      name: fieldName,
      type: z.enum(FIELD_TYPES),
      options: options.default([]),
      required: z.boolean().default(false),
      hint: text(200).default(''),
      projectKey: z.string().toUpperCase().nullish().describe('Leave out to add it to every project'),
    }),
    async handle(c) {
      const b = c.body,
        p = b.projectKey ? await writableProject(c, b.projectKey) : null;
      await freeName(c, b.name, p?.id ?? null, null);
      const [r] = await c.sql(
        `insert into custom_fields (workspace_id, project_id, name, type, options, required, hint, position) values ($1,$2,$3,$4,$5,$6,$7,(select coalesce(max(position), 0) + 1 from custom_fields)) returning id`,
        [
          c.workspaceId,
          p?.id ?? null,
          b.name,
          b.type,
          JSON.stringify(checkOptions(b.type, b.options)),
          b.required && b.type !== 'checkbox',
          b.hint,
        ],
      );
      await c.record({
        event: 'field.created',
        summary: `added the custom field ${b.name}`,
        type: 'field',
        ref: r.id,
      });
      return getField(c, r.id);
    },
  }),
  endpoint({
    method: 'put',
    path: '/custom-fields/order',
    tag: 'Custom fields',
    summary: 'Set the order custom fields are shown in',
    perm: 'workflows:write',
    body: z.object({ ids: z.array(z.uuid()).min(1).max(500) }),
    async handle(c) {
      await c.sql(
        `update custom_fields f set position = x.n from unnest($1::uuid[]) with ordinality as x(id, n) where f.id = x.id`,
        [c.body.ids],
      );
      await c.record({ event: 'field.updated', summary: 'changed the order of custom fields', type: 'field' });
    },
  }),
  endpoint({
    method: 'patch',
    path: '/custom-fields/{id}',
    tag: 'Custom fields',
    summary: 'Edit a custom field. Its type and project stay as they are',
    perm: 'workflows:write',
    params: idParams,
    body: z.object({ name: fieldName, options, required: z.boolean(), hint: text(200) }).partial(),
    async handle(c) {
      const b = c.body,
        [row] = await c.sql(`select project_id from custom_fields where id = $1 for update`, [c.params.id]),
        old = await getField(c, c.params.id);
      if (b.name) await freeName(c, b.name, row.project_id, old.id);
      const next = b.options && checkOptions(old.type, b.options, old.options);
      const u = patch({
        name: b.name,
        options: next && JSON.stringify(next),
        required: b.required === undefined ? undefined : b.required && old.type !== 'checkbox',
        hint: b.hint,
      });
      await c.sql(`update custom_fields set ${u.set} where id = $1`, [old.id, ...u.values]);
      const gone = next ? old.options.filter((o) => !next.some((n) => n.id === o.id)).map((o) => o.id) : [];
      if (gone.length && old.type === 'choice')
        await c.sql(`update cases set custom = custom - $1::text where custom->>$1::text = any($2::text[])`, [
          old.id,
          gone,
        ]);
      if (gone.length && old.type === 'choices') {
        await c.sql(
          `update cases set custom = jsonb_set(custom, array[$1::text], (custom->$1::text) - $2::text[]) where custom ? $1::text`,
          [old.id, gone],
        );
        await c.sql(`update cases set custom = custom - $1::text where custom->$1::text = '[]'::jsonb`, [old.id]);
      }
      await c.record({
        event: 'field.updated',
        summary: `edited the custom field ${b.name ?? old.name}`,
        type: 'field',
        ref: old.id,
      });
      return getField(c, old.id);
    },
  }),
  endpoint({
    method: 'delete',
    path: '/custom-fields/{id}',
    tag: 'Custom fields',
    summary: 'Delete a custom field, and its value on every case',
    perm: 'workflows:write',
    params: idParams,
    async handle(c) {
      const f = await getField(c, c.params.id);
      await c.sql(`delete from custom_fields where id = $1`, [f.id]);
      await c.sql(`update cases set custom = custom - $1::text where custom ? $1::text`, [f.id]);
      await c.record({ event: 'field.deleted', summary: `deleted the custom field ${f.name}`, type: 'field' });
    },
  }),
];
