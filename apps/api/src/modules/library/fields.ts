import { invalid, type Ctx } from '../../kernel.ts';
import type { CustomField } from '@qore/shared/library';

/** Fields on a project's cases: the workspace's own, then the project's. */
export const fieldsFor = (c: Ctx, projectId: string) =>
  c.sql<Pick<CustomField, 'id' | 'name' | 'type' | 'options' | 'required'>>(
    `select id, name, type, options, required from custom_fields where project_id is null or project_id = $1 order by project_id nulls first, position, created_at`,
    [projectId],
  );
type Field = Awaited<ReturnType<typeof fieldsFor>>[number];

const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
const option = (f: Field, v: unknown) =>
  f.options.find((o) => o.id === v || (typeof v === 'string' && same(o.label, v)))?.id;
const isEmpty = (v: unknown) => v === null || v === undefined || v === '' || (Array.isArray(v) && !v.length);

/** Turns what was sent into what is stored, or says what is wrong. Empty becomes null. */
export function fieldValue(f: Field, v: unknown, people: Set<string>): { value: unknown } | { problem: string } {
  if (isEmpty(v)) return { value: null };
  switch (f.type) {
    case 'text':
      return typeof v !== 'string' && typeof v !== 'number'
        ? { problem: 'Enter text.' }
        : String(v).length > 5000
          ? { problem: 'Keep this under 5,000 characters.' }
          : { value: String(v).trim() || null };
    case 'number': {
      const n = typeof v === 'string' || typeof v === 'number' ? Number(v) : NaN;
      return Number.isFinite(n) ? { value: n } : { problem: 'Enter a number.' };
    }
    case 'checkbox':
      return typeof v === 'boolean' ? { value: v || null } : { problem: 'Send true or false.' };
    case 'date': {
      const d = typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) ? new Date(`${v}T00:00:00Z`) : null;
      return d && !Number.isNaN(+d) && d.toISOString().startsWith(v as string)
        ? { value: v }
        : { problem: 'Enter a date, like 2026-01-31.' };
    }
    case 'person':
      return people.has(v as string) ? { value: v } : { problem: 'Choose someone in this workspace.' };
    case 'choice': {
      const id = option(f, v);
      return id ? { value: id } : { problem: `Choose one of the options.` };
    }
    case 'choices': {
      const ids = (Array.isArray(v) ? v : [v]).map((x) => option(f, x));
      return ids.includes(undefined)
        ? { problem: 'Choose from the options.' }
        : { value: f.options.map((o) => o.id).filter((id) => ids.includes(id)) };
    }
  }
}
export const memberIds = async (c: Ctx) =>
  new Set((await c.sql(`select user_id from members where removed_at is null`)).map((r) => r.user_id as string));

/**
 * Checks the values sent for a case and adds them to those it has. Keys are a field's id or its name; null clears one.
 * Values already on the case are not checked again, so a field that changed since never blocks an unrelated edit.
 */
export async function mergeCustom(
  c: Ctx,
  projectId: string,
  given: Record<string, unknown>,
  kept: Record<string, unknown> = {},
  lenient = false,
) {
  const fields = await fieldsFor(c, projectId);
  const out: Record<string, unknown> = { ...kept },
    problems: Record<string, string> = {};
  const people = fields.some((f) => f.type === 'person') ? await memberIds(c) : new Set<string>();
  for (const [key, v] of Object.entries(given)) {
    const f = fields.find((x) => x.id === key) ?? fields.find((x) => same(x.name, key));
    if (!f) {
      if (isEmpty(v)) continue;
      throw invalid(`There is no custom field "${key.slice(0, 80)}" in this project.`, {
        [`custom.${key}`]: 'This field does not exist.',
      });
    }
    if (f.id in kept && JSON.stringify(kept[f.id]) === JSON.stringify(v)) continue;
    const r = fieldValue(f, v, people);
    if ('problem' in r) problems[`custom.${f.id}`] = r.problem;
    else out[f.id] = r.value;
  }
  for (const f of fields)
    if (!lenient && f.required && f.type !== 'checkbox' && isEmpty(out[f.id]))
      problems[`custom.${f.id}`] ??= `Fill in ${f.name}.`;
  if (Object.keys(problems).length) throw invalid(Object.values(problems)[0], problems);
  return Object.fromEntries(
    Object.keys(out)
      .filter((k) => !isEmpty(out[k]))
      .sort()
      .map((k) => [k, out[k]]),
  );
}
