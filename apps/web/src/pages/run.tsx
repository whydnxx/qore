import { ListChecks, Pencil, Trash2 } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useLocation, useSearch } from 'wouter';
import { queryClient, refresh, send, useGet } from '../api.ts';
import { useMembers, useProject, useWorkspace } from '../context.tsx';
import { Slot } from '../registry.tsx';
import { refOf } from '@qore/shared/library';
import { Discussion } from '../ui/discussion.tsx';
import { AddFiles, FileList, useUploads } from '../ui/files.tsx';
import { RESULT_STATUSES, type Result, type ResultStatus, type RunCase, type RunDetail } from '@qore/shared/types';
import {
  Ago,
  Avatar,
  Button,
  Chip,
  Confirm,
  cx,
  Dialog,
  Field,
  Form,
  IconButton,
  Input,
  Loading,
  Page,
  Problem,
  Select,
  STATUS,
  Strip,
  Textarea,
  useKeys,
  useToast,
} from '../ui/index.tsx';
import { Steps } from '../ui/steps.tsx';
import { finished, stripLabel, Tally } from '../ui/tally.tsx';
import { DefectForm } from '../ui/defect-form.tsx';

export function RunPage({ number }: { number: number }) {
  const { api, base, key, can } = useProject(),
    { user } = useWorkspace(),
    path = `${api}/runs/${number}`,
    q = useGet<RunDetail>(path),
    run = q.data,
    [, go] = useLocation(),
    search = useSearch();
  const { attempt, notify } = useToast(),
    people = useMembers(),
    [filter, setFilter] = useState(''),
    [showList, setShowList] = useState(false),
    [asked, setAsked] = useState<string | null>(null),
    [dialog, setDialog] = useState<'edit' | 'delete' | 'finish' | 'defect' | null>(null),
    note = useRef<HTMLTextAreaElement>(null);
  const cases = run?.cases ?? [],
    wanted = new URLSearchParams(search).get('case'),
    uploads = useUploads({ scope: wanted });
  const index = Math.max(
      0,
      cases.findIndex((c) => refOf(c) === wanted),
    ),
    item = wanted
      ? cases[index]
      : (cases.find((c) => c.status === 'untested' && (!c.assignee || c.assignee.id === user.id)) ?? cases[0]),
    at = item ? cases.indexOf(item) : 0;
  const open = (c: RunCase) => {
    setAsked(null);
    setShowList(false);
    go(`${base}/runs/${number}?case=${refOf(c)}`, { replace: true });
  };
  // Without this the "first untested case" would change under the tester when a colleague finishes it.
  useEffect(() => {
    if (!wanted && item) go(`${base}/runs/${number}?case=${refOf(item)}`, { replace: true });
  }, [wanted, item?.id]);
  const next = () => {
    for (let k = 1; k < cases.length; k++) {
      const c = cases[(at + k) % cases.length];
      if (c.status === 'untested') return open(c);
    }
    setAsked(null);
    notify('Every case in this run has a result.');
  };
  const live = run?.status === 'open' && can('execute');
  const record = async (status: ResultStatus) => {
    if (!item || !live) return;
    const attachmentIds = uploads.items.length ? await attempt(uploads.ready()) : [];
    if (!attachmentIds) return;
    const comment = note.current?.value.trim() || undefined,
      before = queryClient.getQueryData([path]);
    // Show it at once: testers work through hundreds of these.
    queryClient.setQueryData<RunDetail>([path], (r) => {
      if (!r) return r;
      const cs = r.cases.map((c) => (c.id === item.id ? { ...c, status, comment: comment ?? null } : c)),
        counts = { ...r.counts, [item.status]: r.counts[item.status] - 1 };
      counts[status]++;
      let i = -1;
      return {
        ...r,
        cases: cs,
        counts,
        strip: r.strip.replace(/[^|]/g, (ch) => (++i === at ? STATUS[status].letter : ch)),
      };
    });
    const ok = await attempt(
      send('POST', `${path}/results`, {
        results: [{ case: item.number, variant: item.variant, status, comment, attachmentIds }],
      }),
    );
    if (!ok) {
      queryClient.setQueryData([path], before);
      return;
    }
    if (note.current) note.current.value = '';
    uploads.clear();
    refresh(api);
    if (status === 'failed' && can('defects:write')) setAsked(refOf(item));
    else next();
  };
  useKeys(
    {
      p: () => record('passed'),
      f: () => record('failed'),
      b: () => record('blocked'),
      s: () => record('skipped'),
      j: () => cases[at + 1] && open(cases[at + 1]),
      k: () => cases[at - 1] && open(cases[at - 1]),
    },
    !!item,
  );
  const groups = useMemo(() => {
    const g: { suite: string; items: typeof cases }[] = [];
    for (const c of cases) {
      if (filter === 'mine' ? c.assignee?.id !== user.id : filter && c.status !== filter) continue;
      if (g.at(-1)?.suite !== c.suite) g.push({ suite: c.suite, items: [] });
      g.at(-1)!.items.push(c);
    }
    return g;
  }, [cases, filter, user.id]);
  const past =
    useGet<Result[]>(item ? `${path}/cases/${item.number}/results?variant=${item.variant}` : null).data ?? [];
  if (q.error) return <Problem error={q.error} retry={q.refetch} />;
  if (!run) return <Loading />;
  const setStatus = async (status: 'open' | 'finished') => {
    if (await attempt(send('PATCH', path, { status }))) {
      notify(status === 'finished' ? `Run ${number} finished` : `Run ${number} reopened`);
      refresh(api);
    }
  };
  const assign = async (assigneeId: string, numbers: number[], variant?: number) => {
    await attempt(send('POST', `${path}/assign`, { cases: numbers, variant, assigneeId: assigneeId || null }));
    refresh(api);
  };
  const peopleOptions = [
    { value: '', label: 'Nobody' },
    ...people.filter((p) => p.role !== 'viewer').map((p) => ({ value: p.id, label: p.name })),
  ];
  return (
    <Page
      flush
      title={run.name}
      sub={
        <>
          Run {run.number}
          {run.environment && ` on ${run.environment}`},{' '}
          {run.source === 'ci' ? 'sent from CI' : `started by ${run.createdBy?.name ?? 'API'}`}{' '}
          <Ago at={run.createdAt} />
          {run.finishedAt && (
            <>
              , finished <Ago at={run.finishedAt} />
            </>
          )}
        </>
      }
      actions={
        <>
          <Button className="only-s" icon={ListChecks} aria-expanded={showList} onClick={() => setShowList(!showList)}>
            {showList ? 'Hide cases' : 'All cases'}
          </Button>
          {can('runs:write') && (
            <>
              <IconButton icon={Pencil} label="Edit run" onClick={() => setDialog('edit')} />
              {can('delete') && <IconButton icon={Trash2} label="Delete run" onClick={() => setDialog('delete')} />}
              {run.status === 'open' ? (
                <Button
                  kind="primary"
                  onClick={() => (run.counts.untested ? setDialog('finish') : setStatus('finished'))}
                >
                  Finish run
                </Button>
              ) : (
                <Button onClick={() => setStatus('open')}>Reopen run</Button>
              )}
            </>
          )}
        </>
      }
    >
      <section aria-label="Progress" className="col" style={{ padding: '4px 28px 22px', gap: 20 }}>
        {run.description && <p className="pre">{run.description}</p>}
        <Strip
          value={run.strip}
          height={64}
          label={stripLabel(run.counts)}
          current={at}
          onPick={(i) => open(cases[i])}
        />
        <div className="row" style={{ gap: '6px 22px' }}>
          <strong>
            {finished(run.counts)} of {run.counts.total} done
          </strong>
          <Tally counts={run.counts} />
        </div>
        <div className="row">
          <Slot name="RunPanel" props={{ run }} />
        </div>
      </section>
      <div className="runner">
        <section className={cx('run-list', showList && 'open')} aria-label="Cases in this run">
          <Select
            aria-label="Show"
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
            options={[
              { value: '', label: 'All cases' },
              { value: 'mine', label: 'Assigned to me' },
              ...(['untested', ...RESULT_STATUSES] as const).map((s) => ({ value: s, label: STATUS[s].label })),
            ]}
          />
          {groups.map((g, i) => (
            <div key={i} className="col" style={{ gap: 2 }}>
              <h2>{g.suite || 'No suite'}</h2>
              {g.items.map((c) => (
                <button
                  key={c.id}
                  type="button"
                  className={c === item ? 'on' : ''}
                  aria-current={c === item || undefined}
                  onClick={() => open(c)}
                >
                  <span className={`dot ${c.status}`} />
                  <span className="grow">{c.title}</span>
                  <span className="sr">{STATUS[c.status].label}</span>
                  <Avatar person={c.assignee} size={22} />
                </button>
              ))}
            </div>
          ))}
          {!groups.length && (
            <p className="mut" style={{ padding: 12 }}>
              No cases to show.
            </p>
          )}
        </section>
        {item && (
          <section className="run-case" aria-label="Current case">
            <div className="row between" style={{ alignItems: 'flex-start' }}>
              <div className="col grow" style={{ gap: 6 }}>
                <Link className="mut" href={`${base}/cases/${item.number}`}>
                  {key}-{item.number}
                </Link>
                <h2 style={{ fontSize: 24 }}>{item.title}</h2>
              </div>
              <Chip status={item.status} />
            </div>
            {item.preconditions && (
              <div className="col" style={{ gap: 4 }}>
                <h3>Before you start</h3>
                <p className="mut pre">{item.preconditions}</p>
              </div>
            )}
            <Steps steps={item.steps} />
            {asked === refOf(item) ? (
              <div className="notice bad col">
                <strong>Marked as failed. Log a defect?</strong>
                <span className="small">The steps, environment and this case are attached for you.</span>
                <div className="row">
                  <Button kind="primary" onClick={() => setDialog('defect')}>
                    Log defect
                  </Button>
                  <Button onClick={next}>Continue without one</Button>
                </div>
              </div>
            ) : (
              live && (
                <div className="col" key={item.id}>
                  <Field label="Comment">
                    <Textarea
                      ref={note}
                      rows={2}
                      placeholder="What you saw. Saved with the result."
                      onPaste={uploads.onPaste}
                    />
                  </Field>
                  <AddFiles uploads={uploads} />
                </div>
              )
            )}
            {live ? (
              <div className="verdicts">
                {RESULT_STATUSES.map((s) => {
                  const I = STATUS[s].icon;
                  return (
                    <button
                      key={s}
                      type="button"
                      className={s}
                      aria-keyshortcuts={STATUS[s].key}
                      onClick={() => record(s)}
                    >
                      <I size={18} strokeWidth={2.5} aria-hidden />
                      {STATUS[s].verb}
                      <kbd aria-hidden>{STATUS[s].key.toUpperCase()}</kbd>
                    </button>
                  );
                })}
              </div>
            ) : (
              <p className="notice">
                {run.status === 'finished'
                  ? 'This run is finished. Reopen it to change a result.'
                  : 'You can view this run, but your role cannot record results.'}
              </p>
            )}
            <div className="row" style={{ gap: 16 }}>
              {can('runs:write') && run.status === 'open' ? (
                <label className="row">
                  <span className="mut">Assigned to</span>
                  <Select
                    value={item.assignee?.id ?? ''}
                    onChange={(e) => assign(e.target.value, [item.number], item.variant)}
                    options={peopleOptions}
                  />
                </label>
              ) : (
                item.assignee && (
                  <span className="row">
                    <Avatar person={item.assignee} />
                    Assigned to {item.assignee.name}
                  </span>
                )
              )}
              {item.defects.map((d) => (
                <Link key={d} href={`${base}/defects/${d}`}>
                  BUG-{d}
                </Link>
              ))}
              {item.status !== 'untested' && can('defects:write') && asked !== refOf(item) && (
                <Button kind="quiet" onClick={() => setDialog('defect')}>
                  Log defect
                </Button>
              )}
            </div>
            <Slot name="RunCasePanel" props={{ run, item }} />
            {past.length > 0 && (
              <div className="col">
                <h3>Results</h3>
                {past.map((r) => (
                  <div key={r.id} className="comment">
                    <Avatar person={r.by ?? { id: 'api', name: r.via ?? 'API' }} />
                    <div>
                      <Chip status={r.status} />{' '}
                      <span className="mut small">
                        {r.by?.name ?? r.via}, <Ago at={r.at} />
                        {r.durationMs !== null && `, took ${(r.durationMs / 1000).toFixed(1)} s`}
                      </span>
                      {r.comment && (
                        <p className="pre" style={{ marginTop: 4 }}>
                          {r.comment}
                        </p>
                      )}
                      <FileList files={r.files} />
                    </div>
                  </div>
                ))}
              </div>
            )}
            <Discussion type="run" number={number} />
          </section>
        )}
      </div>
      {dialog === 'edit' && (
        <Dialog title="Edit run" onClose={() => setDialog(null)}>
          <Form
            submit="Save run"
            onCancel={() => setDialog(null)}
            onSubmit={async (v) => {
              await send('PATCH', path, { name: v.name, environment: v.environment, description: v.description });
              if (v.assign)
                await assign(
                  v.assign === 'none' ? '' : v.assign,
                  cases.filter((c) => c.status === 'untested').map((c) => c.number),
                );
              refresh(api);
              setDialog(null);
            }}
          >
            {(e) => (
              <>
                <Field label="Name" error={e.name}>
                  <Input name="name" defaultValue={run.name} />
                </Field>
                <Field label="Environment">
                  <Input name="environment" defaultValue={run.environment} />
                </Field>
                <Field label="Notes for testers">
                  <Textarea name="description" defaultValue={run.description} />
                </Field>
                {run.status === 'open' && run.counts.untested > 0 && (
                  <Field label="Assign every untested case to">
                    <Select
                      name="assign"
                      options={[
                        { value: '', label: 'Leave as they are' },
                        { value: 'none', label: 'Nobody' },
                        ...peopleOptions.slice(1),
                      ]}
                    />
                  </Field>
                )}
              </>
            )}
          </Form>
        </Dialog>
      )}
      {dialog === 'finish' && (
        <Dialog title={`Finish run ${number}?`} onClose={() => setDialog(null)}>
          <Form
            submit="Finish run"
            onCancel={() => setDialog(null)}
            onSubmit={async () => {
              await setStatus('finished');
              setDialog(null);
            }}
          >
            <p>
              {run.counts.untested} of {run.counts.total} cases have no result yet. They stay untested, and you can
              reopen the run later.
            </p>
          </Form>
        </Dialog>
      )}
      {dialog === 'delete' && (
        <Confirm
          title={`Delete run ${number}?`}
          body="Its results are deleted too. Test cases and defects are kept."
          action="Delete run"
          onClose={() => setDialog(null)}
          onConfirm={async () => {
            await send('DELETE', path);
            go(`${base}/runs`);
            refresh(api);
          }}
        />
      )}
      {dialog === 'defect' && item && (
        <DefectForm
          from={{
            caseNumber: item.number,
            runNumber: number,
            variant: item.variant,
            title: `${item.title} fails`,
            description: [
              run.environment && `Environment: ${run.environment}`,
              item.comment,
              item.steps.length &&
                `Steps:\n${item.steps.map((s, i) => `${i + 1}. ${s.action}${s.expected ? `\n   Expected: ${s.expected}` : ''}`).join('\n')}`,
            ]
              .filter(Boolean)
              .join('\n\n'),
          }}
          onClose={() => setDialog(null)}
          onSaved={(d) => {
            notify(`BUG-${d.number} logged and linked to ${key}-${item.number}`);
            if (asked) next();
          }}
        />
      )}
    </Page>
  );
}
