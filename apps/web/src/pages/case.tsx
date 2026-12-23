import { Copy, Trash2 } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Link, useLocation, useSearch } from 'wouter';
import { refresh, send, useGet, type RequestError } from '../api.ts';
import { useProject, useWorkflows } from '../context.tsx';
import { Slot, type CaseDraft } from '../registry.tsx';
import { Discussion } from '../ui/discussion.tsx';
import { FieldValues } from '../features/library/fields.tsx';
import { ParametersEditor, ParametersTable } from '../features/library/parameters.tsx';
import { StepsEditor, emptyStep, isFilled } from '../features/library/steps-editor.tsx';
import { NO_PARAMETERS } from '@qore/shared/library';
import {
  CASE_TYPES,
  METHODS,
  PRIORITIES,
  SEVERITIES,
  type CaseDetail,
  type CaseVersion,
  type Suite,
} from '@qore/shared/types';
import {
  Ago,
  Button,
  Confirm,
  Dialog,
  Field,
  IconButton,
  Input,
  Loading,
  Page,
  Problem,
  Select,
  Strip,
  Textarea,
  useToast,
} from '../ui/index.tsx';
import { Steps } from '../ui/steps.tsx';
import { suiteOptions } from '../ui/suites.ts';

const blank = (suiteId: string | null, title = ''): CaseDraft => ({
  title,
  description: '',
  preconditions: '',
  steps: [emptyStep()],
  parameters: NO_PARAMETERS,
  priority: 'medium',
  severity: 'major',
  type: 'functional',
  method: 'manual',
  tags: [],
  automationId: null,
  suiteId,
  custom: {},
});
const toDraft = (k: CaseDetail): CaseDraft => ({
  title: k.title,
  description: k.description,
  preconditions: k.preconditions,
  steps: k.steps.length ? k.steps : [emptyStep()],
  parameters: k.parameters,
  priority: k.priority,
  severity: k.severity,
  type: k.type,
  method: k.method,
  tags: k.tags,
  automationId: k.automationId,
  suiteId: k.suiteId,
  custom: k.custom,
});

export function CasePage({ number }: { number: number | null }) {
  const { api } = useProject(),
    q = useGet<CaseDetail>(number ? `${api}/cases/${number}` : null);
  if (q.error) return <Problem error={q.error} retry={q.refetch} />;
  if (number && !q.data) return <Loading />;
  return <Editor key={number ?? 'new'} item={q.data ?? null} />;
}
function Editor({ item }: { item: CaseDetail | null }) {
  const { api, base, key, can } = useProject(),
    [, go] = useLocation(),
    search = useSearch(),
    { notify, attempt } = useToast(),
    w = useWorkflows(),
    suites = useGet<Suite[]>(`${api}/suites`).data ?? [];
  const [d, setD] = useState<CaseDraft>(() => {
      const q = new URLSearchParams(search);
      return item ? toDraft(item) : blank(q.get('suite'), q.get('title') ?? '');
    }),
    // A new case that arrives with a title is not saved yet, so it counts as changed.
    [saved, setSaved] = useState(() => JSON.stringify(item ? d : blank(d.suiteId))),
    [version, setVersion] = useState(item?.version);
  const [errors, setErrors] = useState<Record<string, string>>({}),
    [message, setMessage] = useState(''),
    [busy, setBusy] = useState(false),
    [remove, setRemove] = useState(false),
    [tags, setTags] = useState(d.tags.join(', '));
  const change = (c: Partial<CaseDraft>) => setD((x) => ({ ...x, ...c })),
    dirty = JSON.stringify(d) !== saved,
    edit = can('cases:write');
  const load = (k: CaseDetail) => {
    const n = toDraft(k);
    setD(n);
    setSaved(JSON.stringify(n));
    setTags(n.tags.join(', '));
    setVersion(k.version);
    setMessage('');
  };
  // A colleague saved. With nothing typed here, just show theirs; otherwise the save below will say so.
  useEffect(() => {
    if (item && item.version !== version && !dirty && !busy) load(item);
  }, [item?.version]);
  useEffect(() => {
    if (!dirty) return;
    const h = (e: BeforeUnloadEvent) => e.preventDefault();
    addEventListener('beforeunload', h);
    return () => removeEventListener('beforeunload', h);
  }, [dirty]);
  const save = async () => {
    setBusy(true);
    setErrors({});
    setMessage('');
    try {
      const body = { ...d, steps: d.steps.filter(isFilled) };
      const k = await send<CaseDetail>(
        item ? 'PATCH' : 'POST',
        item ? `${api}/cases/${item.number}` : `${api}/cases`,
        item ? { ...body, version } : body,
      );
      load(k);
      refresh(api);
      notify(item ? 'Changes saved' : `Added ${key}-${k.number}`);
      if (!item) go(`${base}/cases/${k.number}`, { replace: true });
    } catch (e) {
      const r = e as RequestError;
      setErrors(r.fields ?? {});
      setMessage(r.message);
    }
    setBusy(false);
  };
  const copy = async () => {
    const r = await attempt(send<{ numbers: number[] }>('POST', `${api}/cases/copy`, { numbers: [item!.number] }));
    if (!r) return;
    refresh(api);
    notify(`Copied to ${key}-${r.numbers[0]}`);
    go(`${base}/cases/${r.numbers[0]}`);
  };
  const setStatus = async (status: string) => {
    const k = await attempt(send<CaseDetail>('PATCH', `${api}/cases/${item!.number}`, { status }));
    if (k) {
      setVersion(k.version);
      refresh(api);
    }
  };
  const wf = w?.case;
  return (
    <Page
      flush
      title={item ? item.title : 'New test case'}
      sub={
        item ? (
          <>
            {key}-{item.number} in{' '}
            <Link href={`${base}/cases${item.suiteId ? `?suite=${item.suiteId}` : ''}`}>
              {item.suiteName ?? 'No suite'}
            </Link>
          </>
        ) : (
          'Say what to check and what should happen'
        )
      }
      actions={
        edit && (
          <>
            {item && !dirty && <IconButton icon={Copy} label="Copy case" onClick={copy} />}
            {item && can('delete') && <IconButton icon={Trash2} label="Delete case" onClick={() => setRemove(true)} />}
            {dirty && item && <Button onClick={() => load(item)}>Discard changes</Button>}
            {!item && (
              <Link className="btn" href={`${base}/cases`}>
                Cancel
              </Link>
            )}
            <Button kind="primary" onClick={save} busy={busy} disabled={!dirty}>
              {item ? 'Save changes' : 'Add case'}
            </Button>
          </>
        )
      }
    >
      <div
        className="editor"
        onKeyDown={(e) => {
          if (edit && (e.metaKey || e.ctrlKey) && e.key === 's') {
            e.preventDefault();
            if (dirty) save();
          }
        }}
      >
        <section>
          {message && (
            <div className="form-error row between" role="alert">
              <span>{message}</span>
              {item && item.version !== version && <Button onClick={() => load(item)}>Reload the case</Button>}
            </div>
          )}
          {edit ? (
            <fieldset disabled={busy} className="col plainset" style={{ gap: 20 }}>
              <Field label="Title" error={errors.title}>
                <Input
                  value={d.title}
                  onChange={(e) => change({ title: e.target.value })}
                  autoFocus={!item}
                  style={{ fontSize: 16 }}
                />
              </Field>
              <Field label="Description" error={errors.description}>
                <Textarea rows={2} value={d.description} onChange={(e) => change({ description: e.target.value })} />
              </Field>
              <Field
                label="Before you start"
                hint="Data, accounts or settings the tester needs"
                error={errors.preconditions}
              >
                <Textarea
                  rows={2}
                  value={d.preconditions}
                  onChange={(e) => change({ preconditions: e.target.value })}
                />
              </Field>
              <div className="col">
                <div className="row between">
                  <h2 style={{ fontSize: 14 }}>Steps</h2>
                  <div className="row" style={{ gap: 0 }}>
                    <Slot name="CaseTools" props={{ draft: d, apply: change }} />
                  </div>
                </div>
                <StepsEditor steps={d.steps} onChange={(steps) => change({ steps })} />
              </div>
              <ParametersEditor draft={d} error={errors.parameters} onChange={(parameters) => change({ parameters })} />
            </fieldset>
          ) : (
            <div className="col" style={{ gap: 20 }}>
              {d.description && <p className="pre">{d.description}</p>}
              {d.preconditions && (
                <div className="col">
                  <h2 style={{ fontSize: 14 }}>Before you start</h2>
                  <p className="pre mut">{d.preconditions}</p>
                </div>
              )}
              <h2 style={{ fontSize: 14 }}>Steps</h2>
              <Steps steps={item?.steps ?? []} />
              <ParametersTable value={d.parameters} />
            </div>
          )}
          {item && (
            <>
              <Slot name="CasePanel" props={{ item }} />
              <Discussion type="case" number={item.number} />
            </>
          )}
        </section>
        <aside aria-label="Details">
          {item && wf && (
            <div className="col">
              <h2 style={{ fontSize: 15 }}>Status</h2>
              <div className="statuses">
                {wf.statuses.map((s) => (
                  <button
                    key={s.key}
                    type="button"
                    aria-pressed={s.key === item.status}
                    disabled={!edit || (s.key !== item.status && !wf.transitions[item.status]?.includes(s.key))}
                    onClick={() => s.key !== item.status && setStatus(s.key)}
                  >
                    {s.label}
                  </button>
                ))}
              </div>
            </div>
          )}
          <fieldset disabled={!edit || busy} className="col plainset" style={{ gap: 16 }}>
            <Field label="Suite" error={errors.suiteId}>
              <Select
                value={d.suiteId ?? ''}
                onChange={(e) => change({ suiteId: e.target.value || null })}
                options={suiteOptions(suites)}
              />
            </Field>
            <Field label="Priority">
              <Select
                value={d.priority}
                onChange={(e) => change({ priority: e.target.value as any })}
                options={PRIORITIES}
              />
            </Field>
            <Field label="Severity" hint="How bad it is if this fails">
              <Select
                value={d.severity}
                onChange={(e) => change({ severity: e.target.value as any })}
                options={SEVERITIES}
              />
            </Field>
            <Field label="Type">
              <Select value={d.type} onChange={(e) => change({ type: e.target.value as any })} options={CASE_TYPES} />
            </Field>
            <Field label="Method">
              <Select value={d.method} onChange={(e) => change({ method: e.target.value as any })} options={METHODS} />
            </Field>
            <Field label="Tags" hint="Separate with commas">
              <Input
                value={tags}
                onChange={(e) => {
                  setTags(e.target.value);
                  change({
                    tags: [
                      ...new Set(
                        e.target.value
                          .split(',')
                          .map((t) => t.trim())
                          .filter(Boolean),
                      ),
                    ],
                  });
                }}
              />
            </Field>
            <Field
              label="Automated test name"
              error={errors.automationId}
              hint={
                <>
                  Links CI results to this case. You can also put {item ? `${key}-${item.number}` : 'the case ID'} in
                  the test's name.
                </>
              }
            >
              <Input value={d.automationId ?? ''} onChange={(e) => change({ automationId: e.target.value || null })} />
            </Field>
            {edit ? (
              <Slot
                name="CaseFields"
                props={{ value: d.custom, onChange: (custom) => change({ custom }), disabled: false, errors }}
              />
            ) : (
              <FieldValues value={d.custom} />
            )}
          </fieldset>
          {item && item.history.length > 0 && (
            <div className="col">
              <h2 style={{ fontSize: 15 }}>Recent results</h2>
              <Strip
                value={[...item.history]
                  .reverse()
                  .map((h) => h.status[0])
                  .join('')}
                height={34}
                label={`${item.history.filter((h) => h.status === 'failed').length} failed of ${item.history.length}`}
              />
              <Link className="small" href={`${base}/runs/${item.history[0].runNumber}`}>
                Latest in run {item.history[0].runNumber}
              </Link>
            </div>
          )}
          {item && <Versions item={item} onRestored={load} />}
        </aside>
      </div>
      {remove && item && (
        <Confirm
          title={`Delete ${key}-${item.number}?`}
          body="Results from past runs are kept."
          action="Delete case"
          onClose={() => setRemove(false)}
          onConfirm={async () => {
            await send('DELETE', `${api}/cases/${item.number}`);
            refresh(api);
            go(`${base}/cases`);
            notify(`Deleted ${key}-${item.number}`, {
              label: 'Undo',
              run: async () => {
                if (await attempt(send('POST', `${api}/cases/${item.number}/undelete`))) {
                  refresh(api);
                  go(`${base}/cases/${item.number}`);
                }
              },
            });
          }}
        />
      )}
    </Page>
  );
}
function Versions({ item, onRestored }: { item: CaseDetail; onRestored(k: CaseDetail): void }) {
  const { api, can } = useProject(),
    { data = [] } = useGet<CaseVersion[]>(`${api}/cases/${item.number}/versions`),
    [open, setOpen] = useState<CaseVersion | null>(null),
    { notify, attempt } = useToast(),
    s = useGet<CaseVersion>(open ? `${api}/cases/${item.number}/versions/${open.version}` : null).data?.snapshot as any;
  return (
    <div className="col">
      <h2 style={{ fontSize: 15 }}>Version history</h2>
      {data.slice(0, 8).map((v) => (
        <button key={v.version} type="button" className="history" onClick={() => setOpen(v)}>
          Changed {v.changed.join(', ')}
          <span className="mut small">
            {v.by?.name ?? 'API'}, <Ago at={v.at} />
          </span>
        </button>
      ))}
      <span>
        Created
        <br />
        <span className="mut small">
          {item.createdBy?.name ?? 'API'}, <Ago at={item.createdAt} />
        </span>
      </span>
      {open && (
        <Dialog wide title={`Version ${open.version}`} onClose={() => setOpen(null)}>
          <div className="col" style={{ gap: 16 }}>
            <p className="mut">
              This is the case before {open.by?.name ?? 'the API'} changed the {open.changed.join(', ')}.
            </p>
            {s ? (
              <>
                <h3 style={{ fontSize: 17 }}>{s.title}</h3>
                {s.description && <p className="pre">{s.description}</p>}
                {s.preconditions && <p className="pre mut">{s.preconditions}</p>}
                <Steps steps={s.steps} />
                <ParametersTable value={s.parameters ?? NO_PARAMETERS} />
              </>
            ) : (
              <Loading />
            )}
            {can('cases:write') && (
              <div className="actions">
                <Button
                  kind="primary"
                  onClick={async () => {
                    const k = await attempt(
                      send<CaseDetail>('POST', `${api}/cases/${item.number}/versions/${open.version}/restore`),
                    );
                    if (k) {
                      onRestored(k);
                      refresh(api);
                      notify(`Restored version ${open.version}`);
                      setOpen(null);
                    }
                  }}
                >
                  Restore this version
                </Button>
              </div>
            )}
          </div>
        </Dialog>
      )}
    </div>
  );
}
