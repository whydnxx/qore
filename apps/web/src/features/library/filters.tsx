import { Bookmark, SlidersHorizontal, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { refresh, send, useGet } from '../../api.ts';
import { useMembers, useProject, useWorkflows } from '../../context.tsx';
import { useFields } from './fields.tsx';
import type { CaseQuery, CustomField, SavedFilter } from '@qore/shared/library';
import { CASE_TYPES, METHODS, PRIORITIES, RESULT_STATUSES, SEVERITIES } from '@qore/shared/types';
import {
  Button,
  cap,
  Dialog,
  Empty,
  Field,
  Form,
  IconButton,
  Input,
  Select,
  STATUS,
  Tag,
  useToast,
} from '../../ui/index.tsx';

type Choice = { value: string; label: string };
const caps = (l: readonly string[]): Choice[] => l.map((x) => ({ value: x, label: cap(x) }));
const readCustom = (q: CaseQuery): Record<string, unknown> => {
  try {
    return JSON.parse(q.custom || '{}');
  } catch {
    return {};
  }
};
export const isFiltering = (q: CaseQuery) => Object.entries(q).some(([k, v]) => k !== 'suite' && !!v);

/** The row of filters above the list of cases, with the saved ones. */
export function CaseFilters({
  value,
  suite,
  onChange,
  onApply,
}: {
  value: CaseQuery;
  suite: string | null;
  onChange(c: Partial<CaseQuery>): void;
  /** A saved filter replaces everything, the suite too. */
  onApply(q: CaseQuery): void;
}) {
  const { api, key, archived } = useProject(),
    w = useWorkflows(),
    people = useMembers(),
    fields = useFields(key).filter((f) => ['choice', 'choices', 'checkbox', 'person'].includes(f.type)),
    saved = useGet<SavedFilter[]>(`${api}/filters`).data ?? [],
    custom = readCustom(value);
  const inMore = ['severity', 'type', 'result', 'tag', 'custom'] as const,
    count = inMore.filter((k) => k !== 'custom' && value[k]).length + Object.keys(custom).length,
    [more, setMore] = useState(false),
    [dialog, setDialog] = useState<'save' | 'manage' | null>(null);
  const pick = (k: keyof CaseQuery, label: string, options: Choice[]) => (
    <Select
      aria-label={label}
      value={value[k] ?? ''}
      onChange={(e) => onChange({ [k]: e.target.value })}
      options={[{ value: '', label: `Any ${label.toLowerCase()}` }, ...options]}
    />
  );
  const setCustom = (id: string, v: unknown) => {
    const { [id]: _, ...rest } = custom,
      next = v === '' ? rest : { ...rest, [id]: v };
    onChange({ custom: Object.keys(next).length ? JSON.stringify(next) : '' });
  };
  const choices = (f: CustomField): Choice[] =>
    f.type === 'person'
      ? people.map((p) => ({ value: p.id, label: p.name }))
      : f.type === 'checkbox'
        ? [
            { value: 'yes', label: `${f.name}: yes` },
            { value: 'no', label: `${f.name}: no` },
          ]
        : f.options.map((o) => ({ value: o.id, label: o.label }));
  const current = saved.find((f) => same(f.query, { ...value, suite: suite ?? '' }));
  return (
    <>
      {pick('priority', 'Priority', caps(PRIORITIES))}
      {pick('method', 'Method', caps(METHODS))}
      {pick(
        'status',
        'Status',
        (w?.case.statuses ?? []).map((s) => ({ value: s.key, label: s.label })),
      )}
      <Button icon={SlidersHorizontal} aria-expanded={more} onClick={() => setMore(!more)}>
        More filters{count > 0 && ` (${count})`}
      </Button>
      {!saved.length && isFiltering(value) && !archived && (
        <Button icon={Bookmark} onClick={() => setDialog('save')}>
          Save filter
        </Button>
      )}
      {saved.length > 0 && (
        <Select
          aria-label="Saved filters"
          value={current?.id ?? ''}
          onChange={(e) => {
            if (e.target.value === 'save' || e.target.value === 'manage') setDialog(e.target.value);
            else {
              const f = saved.find((x) => x.id === e.target.value);
              onApply(f?.query ?? {});
            }
          }}
          options={[
            { value: '', label: 'Saved filters' },
            ...saved.map((f) => ({ value: f.id, label: f.name })),
            ...(isFiltering(value) && !current && !archived ? [{ value: 'save', label: 'Save this filter…' }] : []),
            { value: 'manage', label: 'Manage saved filters…' },
          ]}
        />
      )}
      {more && (
        <div className="more-filters">
          {pick('severity', 'Severity', caps(SEVERITIES))}
          {pick('type', 'Type', caps(CASE_TYPES))}
          {pick(
            'result',
            'Last result',
            (['untested', ...RESULT_STATUSES] as const).map((s) => ({ value: s, label: STATUS[s].label })),
          )}
          <Input
            aria-label="Tag"
            placeholder="Any tag"
            value={value.tag ?? ''}
            maxLength={40}
            onChange={(e) => onChange({ tag: e.target.value.replace(/^#/, '') })}
          />
          {fields.map((f) => {
            const v = custom[f.id];
            return (
              <Select
                key={f.id}
                aria-label={f.name}
                value={v === true ? 'yes' : v === false ? 'no' : ((v as string) ?? '')}
                onChange={(e) =>
                  setCustom(f.id, f.type === 'checkbox' && e.target.value ? e.target.value === 'yes' : e.target.value)
                }
                options={[{ value: '', label: `Any ${f.name}` }, ...choices(f)]}
              />
            );
          })}
        </div>
      )}
      {dialog === 'save' && <SaveFilter query={{ ...value, suite: suite ?? '' }} onClose={() => setDialog(null)} />}
      {dialog === 'manage' && <ManageFilters list={saved} onClose={() => setDialog(null)} />}
    </>
  );
}
const tidy = (q: CaseQuery) =>
  Object.fromEntries(
    Object.entries(q)
      .filter(([, v]) => v)
      .sort(([a], [b]) => (a < b ? -1 : 1)),
  );
const same = (a: CaseQuery, b: CaseQuery) => JSON.stringify(tidy(a)) === JSON.stringify(tidy(b));

function SaveFilter({ query, onClose }: { query: CaseQuery; onClose(): void }) {
  const { api, can } = useProject(),
    { notify } = useToast();
  return (
    <Dialog title="Save this filter" onClose={onClose}>
      <Form
        submit="Save filter"
        onCancel={onClose}
        onSubmit={async (v) => {
          await send('POST', `${api}/filters`, { name: v.name, shared: v.shared === 'on', query: tidy(query) });
          await refresh(`${api}/filters`);
          notify(`Saved ${v.name}`);
          onClose();
        }}
      >
        {(e) => (
          <>
            <Field label="Name" error={e.name}>
              <Input name="name" maxLength={80} placeholder="High priority, not automated" autoFocus />
            </Field>
            {can('cases:write') && (
              <label className="check">
                <input type="checkbox" name="shared" />
                Share with everyone in this project
              </label>
            )}
          </>
        )}
      </Form>
    </Dialog>
  );
}
function ManageFilters({ list, onClose }: { list: SavedFilter[]; onClose(): void }) {
  const { api, can } = useProject(),
    { attempt } = useToast();
  const act = async (work: Promise<unknown>) => {
    await attempt(work);
    refresh(`${api}/filters`);
  };
  return (
    <Dialog title="Saved filters" onClose={onClose}>
      {!list.length && <Empty title="No saved filters" />}
      <div className="list">
        {list.map((f) =>
          f.mine || can('cases:write') ? (
            <div key={f.id} className="col" style={{ gap: 4 }}>
              <div className="row" style={{ flexWrap: 'nowrap' }}>
                <Input
                  aria-label={`Name of ${f.name}`}
                  defaultValue={f.name}
                  maxLength={80}
                  onBlur={(e) => {
                    const name = e.target.value.trim();
                    if (!name) e.target.value = f.name;
                    else if (name !== f.name) act(send('PATCH', `${api}/filters/${f.id}`, { name }));
                  }}
                />
                <IconButton
                  icon={Trash2}
                  label={`Delete ${f.name}`}
                  onClick={() => act(send('DELETE', `${api}/filters/${f.id}`))}
                />
              </div>
              {f.mine && can('cases:write') ? (
                <label className="check">
                  <input
                    type="checkbox"
                    key={String(f.shared)}
                    defaultChecked={f.shared}
                    onChange={(e) => act(send('PATCH', `${api}/filters/${f.id}`, { shared: e.target.checked }))}
                  />
                  Shared with everyone in this project
                </label>
              ) : (
                f.shared && !f.mine && <span className="mut small">Shared by {f.owner ?? 'the API'}</span>
              )}
            </div>
          ) : (
            <div key={f.id} className="row">
              <Bookmark size={16} aria-hidden />
              {f.name} <Tag>Shared by {f.owner ?? 'the API'}</Tag>
            </div>
          ),
        )}
      </div>
    </Dialog>
  );
}
