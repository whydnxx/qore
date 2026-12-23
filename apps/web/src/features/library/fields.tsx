import { ArrowDown, ArrowUp, Pencil, Plus, Trash2, X } from 'lucide-react';
import { useState } from 'react';
import { refresh, send, useGet } from '../../api.ts';
import { useMembers, useProject, useWorkspace } from '../../context.tsx';
import { FIELD_LABEL, FIELD_TYPES, type CustomField, type FieldType } from '@qore/shared/library';
import type { Project } from '@qore/shared/types';
import {
  Button,
  Confirm,
  Dialog,
  Empty,
  Field,
  Form,
  IconButton,
  Input,
  Loading,
  plural,
  Problem,
  Select,
  Tag,
  Textarea,
  useToast,
} from '../../ui/index.tsx';

export const useFields = (projectKey: string) =>
  useGet<CustomField[]>(`/custom-fields?project=${projectKey}`, { staleTime: 60_000 }).data ?? [];

/** The value as words, for places that only show it. */
function useShown() {
  const people = useMembers();
  return (f: CustomField, v: unknown): string => {
    const label = (id: unknown) => f.options.find((o) => o.id === id)?.label;
    if (v === undefined || v === null) return '';
    if (f.type === 'choice') return label(v) ?? '';
    if (f.type === 'choices') return (v as string[]).map(label).filter(Boolean).join(', ');
    if (f.type === 'checkbox') return v ? 'Yes' : '';
    if (f.type === 'person') return people.find((p) => p.id === v)?.name ?? 'Someone who has left';
    if (f.type === 'date')
      return new Date(`${v}T00:00:00`).toLocaleDateString(undefined, {
        day: 'numeric',
        month: 'short',
        year: 'numeric',
      });
    return String(v);
  };
}
export function FieldValues({ value }: { value: Record<string, unknown> }) {
  const { key } = useProject(),
    shown = useShown(),
    rows = useFields(key).flatMap((f) => {
      const v = shown(f, value[f.id]);
      return v ? [{ f, v }] : [];
    });
  return rows.length ? (
    <dl className="field-values">
      {rows.map(({ f, v }) => (
        <div key={f.id}>
          <dt className="mut">{f.name}</dt>
          <dd className="pre">{v}</dd>
        </div>
      ))}
    </dl>
  ) : null;
}

/** Inputs for a case's custom fields, in the case editor. */
export function CaseFields({
  value,
  onChange,
  errors = {},
  requiredOnly = false,
}: {
  value: Record<string, unknown>;
  onChange(v: Record<string, unknown>): void;
  disabled: boolean;
  errors?: Record<string, string>;
  requiredOnly?: boolean;
}) {
  const { key } = useProject(),
    people = useMembers(),
    fields = useFields(key).filter((f) => !requiredOnly || f.required);
  return (
    <>
      {fields.map((f) => {
        const v = value[f.id] as any,
          set = (x: unknown) => onChange({ ...value, [f.id]: x === '' ? null : x }),
          error = errors[`custom.${f.id}`],
          hint = f.hint || undefined;
        const label = f.required ? `${f.name} (required)` : f.name;
        if (f.type === 'checkbox')
          return (
            <div key={f.id} className="field">
              <label className="check">
                <input type="checkbox" checked={!!v} onChange={(e) => set(e.target.checked || null)} />
                {f.name}
              </label>
              {hint && <span className="hint">{hint}</span>}
            </div>
          );
        if (f.type === 'choices') {
          const on: string[] = v ?? [];
          return (
            <fieldset key={f.id} className="plainset field">
              <legend className="label">{label}</legend>
              {f.options.map((o) => (
                <label key={o.id} className="check">
                  <input
                    type="checkbox"
                    checked={on.includes(o.id)}
                    onChange={(e) => {
                      const next = f.options
                        .map((x) => x.id)
                        .filter((id) => (id === o.id ? e.target.checked : on.includes(id)));
                      set(next.length ? next : null);
                    }}
                  />
                  {o.label}
                </label>
              ))}
              {error ? (
                <span className="error" role="alert">
                  {error}
                </span>
              ) : (
                hint && <span className="hint">{hint}</span>
              )}
            </fieldset>
          );
        }
        return (
          <Field key={f.id} label={label} hint={hint} error={error}>
            {f.type === 'choice' ? (
              <Select
                value={v ?? ''}
                onChange={(e) => set(e.target.value)}
                options={[{ value: '', label: 'Not set' }, ...f.options.map((o) => ({ value: o.id, label: o.label }))]}
              />
            ) : f.type === 'person' ? (
              <Select
                value={v ?? ''}
                onChange={(e) => set(e.target.value)}
                options={[
                  { value: '', label: 'Nobody' },
                  ...(v && !people.some((p) => p.id === v) ? [{ value: v, label: 'Someone who has left' }] : []),
                  ...people.map((p) => ({ value: p.id, label: p.name })),
                ]}
              />
            ) : f.type === 'text' ? (
              <Textarea rows={1} value={v ?? ''} maxLength={5000} onChange={(e) => set(e.target.value)} />
            ) : (
              <Input
                type={f.type === 'date' ? 'date' : 'text'}
                inputMode={f.type === 'number' ? 'decimal' : undefined}
                value={v ?? ''}
                onChange={(e) => set(e.target.value)}
              />
            )}
          </Field>
        );
      })}
    </>
  );
}

function FieldForm({ item, projects, onClose }: { item?: CustomField; projects: Project[]; onClose(): void }) {
  const [type, setType] = useState<FieldType>(item?.type ?? 'text'),
    [options, setOptions] = useState<{ id?: string; label: string }[]>(
      item?.options.length ? item.options : [{ label: '' }],
    ),
    { notify } = useToast(),
    choice = type === 'choice' || type === 'choices',
    lost = item?.used && item.options.some((o) => !options.some((x) => x.id === o.id && x.label.trim()));
  const add = () => {
    setOptions([...options, { label: '' }]);
    requestAnimationFrame(() => [...document.querySelectorAll<HTMLInputElement>('.option input')].at(-1)?.focus());
  };
  return (
    <Dialog title={item ? `Edit ${item.name}` : 'New custom field'} onClose={onClose}>
      <Form
        submit={item ? 'Save field' : 'Add field'}
        onCancel={onClose}
        onSubmit={async (v) => {
          const b = { name: v.name, hint: v.hint, required: v.required === 'on', ...(choice && { options }) };
          await (item
            ? send('PATCH', `/custom-fields/${item.id}`, b)
            : send('POST', '/custom-fields', { ...b, type, projectKey: v.projectKey || null }));
          refresh();
          notify(item ? 'Field saved' : `Added ${v.name}`);
          onClose();
        }}
      >
        {(e) => (
          <>
            <Field label="Name" error={e.name}>
              <Input name="name" defaultValue={item?.name} maxLength={60} autoFocus />
            </Field>
            {item ? (
              <p className="mut">
                {FIELD_LABEL[item.type]}, on {item.projectKey ? `cases in ${item.projectKey}` : 'every project'}. These
                two stay as they are.
              </p>
            ) : (
              <div className="two">
                <Field label="Type">
                  <Select
                    value={type}
                    onChange={(x) => setType(x.target.value as FieldType)}
                    options={FIELD_TYPES.map((t) => ({ value: t, label: FIELD_LABEL[t] }))}
                  />
                </Field>
                <Field label="Show on">
                  <Select
                    name="projectKey"
                    options={[
                      { value: '', label: 'Every project' },
                      ...projects.filter((p) => !p.archivedAt).map((p) => ({ value: p.key, label: p.name })),
                    ]}
                  />
                </Field>
              </div>
            )}
            {choice && (
              <fieldset className="plainset col" style={{ gap: 6 }}>
                <legend className="label">Options</legend>
                {options.map((o, i) => (
                  <div key={o.id ?? `new${i}`} className="row option" style={{ flexWrap: 'nowrap', gap: 4 }}>
                    <Input
                      aria-label={`Option ${i + 1}`}
                      value={o.label}
                      maxLength={100}
                      onChange={(x) => setOptions(options.with(i, { ...o, label: x.target.value }))}
                      onKeyDown={(x) => {
                        if (x.key === 'Enter') {
                          x.preventDefault();
                          add();
                        }
                      }}
                    />
                    <IconButton
                      icon={ArrowUp}
                      label={`Move option ${i + 1} up`}
                      disabled={!i}
                      onClick={() => setOptions(options.with(i, options[i - 1]).with(i - 1, o))}
                    />
                    <IconButton
                      icon={X}
                      label={`Remove option ${i + 1}`}
                      onClick={() => setOptions(options.length > 1 ? options.toSpliced(i, 1) : [{ label: '' }])}
                    />
                  </div>
                ))}
                {e.options && (
                  <span className="error" role="alert">
                    {e.options}
                  </span>
                )}
                {!!lost && <span className="hint">Cases that use a removed option lose that value.</span>}
                <div>
                  <Button icon={Plus} onClick={add}>
                    Add option
                  </Button>
                </div>
              </fieldset>
            )}
            <Field label="Help text" error={e.hint} hint="Optional. Shown under the field">
              <Input name="hint" defaultValue={item?.hint} maxLength={200} />
            </Field>
            {type !== 'checkbox' && (
              <label className="check">
                <input type="checkbox" name="required" defaultChecked={item?.required} />
                Must be filled in to save a case
              </label>
            )}
          </>
        )}
      </Form>
    </Dialog>
  );
}

/** The "Custom fields" tab in workspace settings. */
export function FieldSettings() {
  const { can } = useWorkspace(),
    { attempt } = useToast(),
    edit = can('workflows:write'),
    q = useGet<CustomField[]>('/custom-fields'),
    projects = useGet<Project[]>('/projects').data ?? [];
  const [form, setForm] = useState<{ item?: CustomField } | null>(null),
    [remove, setRemove] = useState<CustomField | null>(null),
    list = q.data;
  if (q.error) return <Problem error={q.error} retry={q.refetch} />;
  if (!list) return <Loading />;
  const add = edit && (
    <Button kind="primary" icon={Plus} onClick={() => setForm({})}>
      New field
    </Button>
  );
  const groups = [...new Set(list.map((f) => f.projectKey))].map((key) => ({
    key,
    name: key ? (projects.find((p) => p.key === key)?.name ?? key) : 'Every project',
    items: list.filter((f) => f.projectKey === key),
  }));
  const swap = async (items: CustomField[], i: number, by: number) => {
    const ids = items.map((f) => f.id);
    await attempt(send('PUT', '/custom-fields/order', { ids: ids.with(i, ids[i + by]).with(i + by, ids[i]) }));
    refresh('/custom-fields');
  };
  return (
    <section className="col" style={{ gap: 20 }}>
      <div className="row between">
        <div className="grow">
          <h2>Custom fields</h2>
          <p className="mut">Extra details for test cases, such as a browser, a team or a ticket.</p>
        </div>
        {list.length > 0 && add}
      </div>
      {!list.length && (
        <Empty title="No custom fields yet" action={add}>
          {edit ? 'Add the details your team keeps about each test case.' : 'An admin can add fields here.'}
        </Empty>
      )}
      {groups.map((g) => (
        <section key={g.key ?? ''} className="col" style={{ gap: 0 }} aria-label={g.name}>
          <h3>{g.name}</h3>
          <div className="list">
            {g.items.map((f, i) => (
              <div key={f.id} className="row between">
                <div className="grow">
                  <strong>{f.name}</strong> {f.required && <Tag tone="tint">Required</Tag>}
                  <p className="mut small">
                    {FIELD_LABEL[f.type]}
                    {f.options.length > 0 && `: ${f.options.map((o) => o.label).join(', ')}`}
                  </p>
                  <p className="mut small">{f.used ? `Filled in on ${plural(f.used, 'case')}` : 'Not used yet'}</p>
                </div>
                {edit && (
                  <div className="row" style={{ gap: 0 }}>
                    <IconButton
                      icon={ArrowUp}
                      label={`Move ${f.name} up`}
                      disabled={!i}
                      onClick={() => swap(g.items, i, -1)}
                    />
                    <IconButton
                      icon={ArrowDown}
                      label={`Move ${f.name} down`}
                      disabled={i === g.items.length - 1}
                      onClick={() => swap(g.items, i, 1)}
                    />
                    <IconButton icon={Pencil} label={`Edit ${f.name}`} onClick={() => setForm({ item: f })} />
                    <IconButton icon={Trash2} label={`Delete ${f.name}`} onClick={() => setRemove(f)} />
                  </div>
                )}
              </div>
            ))}
          </div>
        </section>
      ))}
      {form && <FieldForm {...form} projects={projects} onClose={() => setForm(null)} />}
      {remove && (
        <Confirm
          title={`Delete ${remove.name}?`}
          body={
            remove.used
              ? `Its value is removed from ${plural(remove.used, 'case')}. This cannot be undone.`
              : 'No case has a value for it.'
          }
          action="Delete field"
          onClose={() => setRemove(null)}
          onConfirm={async () => {
            await send('DELETE', `/custom-fields/${remove.id}`);
            refresh();
          }}
        />
      )}
    </section>
  );
}
