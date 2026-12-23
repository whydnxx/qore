import { ExternalLink, Pencil, Plus, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { Link, useLocation } from 'wouter';
import { queryClient, refresh, send, useGet } from '../api.ts';
import { useMembers, useProject, useWorkflows, useWorkspace } from '../context.tsx';
import { Slot } from '../registry.tsx';
import { Discussion } from '../ui/discussion.tsx';
import { SEVERITIES, type Defect } from '@qore/shared/types';
import { refOf } from '@qore/shared/library';
import { labelOf, nextStatuses } from '@qore/shared/workflows';
import {
  Ago,
  Avatar,
  Button,
  cap,
  Confirm,
  cx,
  Empty,
  Field,
  IconButton,
  Loading,
  Page,
  Problem,
  Select,
  useToast,
} from '../ui/index.tsx';
import { DefectForm } from '../ui/defect-form.tsx';
export function DefectsPage() {
  const { api, base, can } = useProject(),
    { user, base: ws } = useWorkspace(),
    { attempt } = useToast(),
    w = useWorkflows()?.defect,
    path = `${api}/defects?limit=500`,
    q = useGet<Defect[]>(path),
    [form, setForm] = useState(false),
    [mine, setMine] = useState(''),
    [drag, setDrag] = useState<Defect | null>(null),
    [over, setOver] = useState('');
  const all = q.data,
    shown = (all ?? []).filter((d) => !mine || d.assignee?.id === user.id),
    open = shown.filter((d) => w?.statuses.find((s) => s.key === d.status)?.category !== 'done').length;
  const move = async (d: Defect, status: string) => {
    const before = queryClient.getQueryData([path]);
    queryClient.setQueryData<Defect[]>([path], (l) => l?.map((x) => (x.id === d.id ? { ...x, status } : x)));
    if (!(await attempt(send('PATCH', `${api}/defects/${d.number}`, { status }))))
      queryClient.setQueryData([path], before);
    refresh(api);
  };
  const allowed = (s: string) => !!drag && drag.status !== s && !!w?.transitions[drag.status]?.includes(s),
    button = can('defects:write') && (
      <Button kind="primary" icon={Plus} onClick={() => setForm(true)}>
        Log defect
      </Button>
    );
  if (q.error) return <Problem error={q.error} retry={q.refetch} />;
  return (
    <Page
      flush
      title="Defects"
      sub={all ? `${open} open, ${shown.length - open} closed` : ' '}
      actions={
        <>
          <Select
            aria-label="Show"
            value={mine}
            onChange={(e) => setMine(e.target.value)}
            options={[
              { value: '', label: 'Everyone' },
              { value: 'me', label: 'Assigned to me' },
            ]}
          />
          {can('workflows:write') && (
            <Link className="btn" href={`${ws}/settings/workflows`}>
              Edit workflow
            </Link>
          )}
          {button}
        </>
      }
    >
      {!all || !w ? (
        <Loading />
      ) : !all.length ? (
        <Empty title="No defects" action={button}>
          Log one here, or from a failed case while you run a test.
        </Empty>
      ) : (
        <div className="board">
          {w.statuses.map((s) => {
            const cards = shown.filter((d) => d.status === s.key);
            return (
              <section
                key={s.key}
                aria-label={s.label}
                className={cx(over === s.key && allowed(s.key) && 'over')}
                style={{ opacity: drag && !allowed(s.key) && drag.status !== s.key ? 0.45 : 1 }}
                onDragOver={(e) => {
                  if (allowed(s.key)) {
                    e.preventDefault();
                    setOver(s.key);
                  }
                }}
                onDrop={(e) => {
                  e.preventDefault();
                  if (drag && allowed(s.key)) move(drag, s.key);
                  setDrag(null);
                  setOver('');
                }}
              >
                <h2>
                  {s.label}
                  <span className="mut">{cards.length}</span>
                </h2>
                {cards.map((d) => (
                  <Link
                    key={d.id}
                    className="card"
                    href={`${base}/defects/${d.number}`}
                    draggable={can('defects:write')}
                    onDragStart={() => setDrag(d)}
                    onDragEnd={() => {
                      setDrag(null);
                      setOver('');
                    }}
                  >
                    <span style={{ fontSize: 15, fontWeight: 500 }}>{d.title}</span>
                    <span className="mut small">
                      BUG-{d.number}
                      {d.caseTitle && ` from ${d.caseTitle}`}
                    </span>
                    <span className="row small">
                      <span className={`sev-${d.severity}`}>{cap(d.severity)}</span>
                      {d.externalUrl && <span className="mut">{d.externalKey ?? 'Linked issue'}</span>}
                      <span style={{ marginLeft: 'auto', display: 'flex' }}>
                        <Avatar person={d.assignee} size={24} />
                      </span>
                    </span>
                  </Link>
                ))}
              </section>
            );
          })}
        </div>
      )}
      {form && <DefectForm onClose={() => setForm(false)} />}
    </Page>
  );
}
export function DefectPage({ number }: { number: number }) {
  const { api, base, key, can } = useProject(),
    { attempt, notify } = useToast(),
    [, go] = useLocation(),
    w = useWorkflows()?.defect,
    people = useMembers(),
    q = useGet<Defect>(`${api}/defects/${number}`),
    d = q.data,
    [dialog, setDialog] = useState<'edit' | 'delete' | null>(null);
  if (q.error) return <Problem error={q.error} retry={q.refetch} />;
  if (!d) return <Loading />;
  const set = async (b: Record<string, unknown>) => {
      await attempt(send('PATCH', `${api}/defects/${number}`, b));
      refresh(api);
    },
    edit = can('defects:write'),
    next = nextStatuses(w, d.status);
  return (
    <Page
      flush
      title={d.title}
      sub={
        <>
          BUG-{d.number}, logged by {d.reporter?.name ?? 'API'} <Ago at={d.createdAt} />
        </>
      }
      actions={
        <>
          {can('delete') && <IconButton icon={Trash2} label="Delete defect" onClick={() => setDialog('delete')} />}
          {edit && (
            <Button icon={Pencil} onClick={() => setDialog('edit')}>
              Edit
            </Button>
          )}
        </>
      }
    >
      <div className="editor">
        <section>
          <p className={cx('pre', !d.description && 'mut')} style={{ fontSize: 15 }}>
            {d.description || 'No description.'}
          </p>
          <Slot name="DefectPanel" props={{ item: d }} />
          <Discussion type="defect" number={number} />
        </section>
        <aside aria-label="Details">
          <div className="col">
            <h2 style={{ fontSize: 15 }}>{labelOf(w, d.status)}</h2>
            {edit && next.length > 0 && (
              <div className="statuses">
                {next.map((s) => (
                  <button key={s.key} type="button" onClick={() => set({ status: s.key })}>
                    Move to {s.label}
                  </button>
                ))}
              </div>
            )}
          </div>
          <Field label="Severity">
            <Select
              disabled={!edit}
              value={d.severity}
              onChange={(e) => set({ severity: e.target.value })}
              options={SEVERITIES}
            />
          </Field>
          <Field label="Assigned to">
            <Select
              disabled={!edit}
              value={d.assignee?.id ?? ''}
              onChange={(e) => set({ assigneeId: e.target.value || null })}
              options={[
                { value: '', label: 'Nobody yet' },
                ...people.filter((p) => p.role !== 'viewer').map((p) => ({ value: p.id, label: p.name })),
              ]}
            />
          </Field>
          {d.caseNumber && (
            <div>
              <h3>Test case</h3>
              <Link href={`${base}/cases/${d.caseNumber}`}>
                {key}-{d.caseNumber} {d.caseTitle}
              </Link>
            </div>
          )}
          {d.runNumber && (
            <div>
              <h3>Found in</h3>
              <Link
                href={`${base}/runs/${d.runNumber}${d.caseNumber ? `?case=${refOf({ number: d.caseNumber, variant: d.runVariant ?? 0 })}` : ''}`}
              >
                Run {d.runNumber}
              </Link>
            </div>
          )}
          {d.externalUrl && (
            <div>
              <h3>Linked issue</h3>
              <a href={d.externalUrl} target="_blank" rel="noreferrer noopener">
                {d.externalKey ?? new URL(d.externalUrl).host} <ExternalLink size={14} aria-hidden />
              </a>
            </div>
          )}
        </aside>
      </div>
      {dialog === 'edit' && <DefectForm item={d} onClose={() => setDialog(null)} />}
      {dialog === 'delete' && (
        <Confirm
          title={`Delete BUG-${number}?`}
          body="The test case and its results are kept."
          action="Delete defect"
          onClose={() => setDialog(null)}
          onConfirm={async () => {
            await send('DELETE', `${api}/defects/${number}`);
            go(`${base}/defects`);
            notify(`Deleted BUG-${number}`);
            refresh(api);
          }}
        />
      )}
    </Page>
  );
}
