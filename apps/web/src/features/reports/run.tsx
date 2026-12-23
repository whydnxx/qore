import { GitCompareArrows, Link2, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { Link } from 'wouter';
import type { RunComparison, RunShare, SharedRun } from '@qore/shared/reports';
import type { RunCaseStatus, RunDetail, RunSummary } from '@qore/shared/types';
import { refresh, send, useGet } from '../../api.ts';
import { refOf } from '@qore/shared/library';
import { useProject, useWorkspace } from '../../context.tsx';
import './reports.css';
import {
  Ago,
  Button,
  Chip,
  Dialog,
  Field,
  Form,
  IconButton,
  Loading,
  Mark,
  Problem,
  Select,
  Strip,
  useTitle,
  useToast,
} from '../../ui/index.tsx';
import { CopyBox } from '../../ui/copy-box.tsx';
import { finished, stripLabel, Tally } from '../../ui/tally.tsx';
import { Attribution } from '../../ui/attribution.tsx';

export function RunTools({ run }: { run: RunDetail }) {
  const { can } = useWorkspace(),
    [open, setOpen] = useState<'compare' | 'share' | null>(null);
  return (
    <div className="row">
      {run.number > 1 && (
        <Button icon={GitCompareArrows} onClick={() => setOpen('compare')}>
          Compare
        </Button>
      )}
      {/* Also in an archived project, where links that were made before can still be turned off. */}
      {can('runs:write') && (
        <Button icon={Link2} onClick={() => setOpen('share')}>
          Share
        </Button>
      )}
      {open === 'compare' && <Compare run={run} onClose={() => setOpen(null)} />}
      {open === 'share' && <Share run={run} onClose={() => setOpen(null)} />}
    </div>
  );
}
function Compare({ run, onClose }: { run: RunDetail; onClose(): void }) {
  const { api, base } = useProject(),
    runs = (useGet<RunSummary[]>(`${api}/runs?limit=100`).data ?? []).filter((r) => r.number !== run.number);
  const same = runs.find((r) => r.number < run.number && (run.planId ? r.planId === run.planId : r.name === run.name)),
    [chosen, setChosen] = useState<number | null>(null),
    other = chosen ?? (same ?? runs.find((r) => r.number < run.number) ?? runs[0])?.number;
  const q = useGet<RunComparison>(other ? `${api}/runs/${run.number}/compare?with=${other}` : null),
    d = q.data;
  const groups =
    d &&
    ([
      ['Newly failing', d.cases.filter((c) => c.after === 'failed' && c.before !== 'failed')],
      ['Fixed', d.cases.filter((c) => c.before === 'failed' && c.after === 'passed')],
      ['Still failing', d.cases.filter((c) => c.before === 'failed' && c.after === 'failed')],
      [
        'Changed in another way',
        d.cases.filter(
          (c) => c.after !== 'failed' && c.after !== 'untested' && !(c.before === 'failed' && c.after === 'passed'),
        ),
      ],
    ] as const);
  const untested = d?.cases.filter((c) => c.after === 'untested').length ?? 0;
  return (
    <Dialog wide title={`Compare run ${run.number}`} onClose={onClose}>
      <div className="col" style={{ gap: 18 }}>
        <Field label="With">
          <Select
            value={other ?? ''}
            onChange={(e) => setChosen(Number(e.target.value))}
            options={runs.map((r) => ({ value: String(r.number), label: `Run ${r.number}, ${r.name}` }))}
          />
        </Field>
        {q.error ? (
          <Problem error={q.error} />
        ) : !groups ? (
          <Loading />
        ) : (
          <>
            {groups.map(
              ([name, items]) =>
                items.length > 0 && (
                  <section key={name} className="col" style={{ gap: 4 }}>
                    <h3>
                      {name}, {items.length}
                    </h3>
                    <div className="list">
                      {items.map((c) => (
                        <div key={`${c.number}.${c.variant}`} className="row between">
                          <Link className="grow" href={`${base}/runs/${run.number}?case=${refOf(c)}`} onClick={onClose}>
                            {c.title}
                          </Link>
                          <span className="row" style={{ gap: 6 }}>
                            <Chip status={c.before as RunCaseStatus} />
                            <span className="mut small">then</span>
                            <Chip status={c.after as RunCaseStatus} />
                          </span>
                        </div>
                      ))}
                    </div>
                  </section>
                ),
            )}
            {untested > 0 && (
              <p className="mut">
                {untested === 1 ? '1 case has' : `${untested} cases have`} no result yet in run {run.number}.
              </p>
            )}
            {!d!.cases.length && <p>Every case that is in both runs has the same result, and none of them failed.</p>}
            {d!.onlyBefore + d!.onlyAfter > 0 && (
              <p className="mut">
                {d!.onlyAfter} cases are only in run {run.number}, and {d!.onlyBefore} only in run {other}.
              </p>
            )}
          </>
        )}
      </div>
    </Dialog>
  );
}
function Share({ run, onClose }: { run: RunDetail; onClose(): void }) {
  const { api, archived } = useProject(),
    { attempt, notify } = useToast(),
    path = `${api}/runs/${run.number}/shares`,
    list = useGet<RunShare[]>(path).data ?? [],
    [url, setUrl] = useState('');
  return (
    <Dialog title={`Share run ${run.number}`} onClose={onClose}>
      <div className="col" style={{ gap: 18 }}>
        <p>
          Anyone with the link sees the run's progress and each case's title and result, without signing in. Names,
          comments and defects are left out.
        </p>
        {archived ? (
          !list.length && <p className="mut">No link works now. Restore the project to make one.</p>
        ) : url ? (
          <>
            <CopyBox label="Share link" value={url} />
            <p className="mut">Copy it now. It is not shown again, and you can turn it off here at any time.</p>
          </>
        ) : (
          <Form
            submit="Make link"
            onSubmit={async (v) => {
              setUrl((await send('POST', path, { days: v.days ? Number(v.days) : null })).url);
              refresh(api);
            }}
          >
            <Field label="Works for">
              <Select
                name="days"
                defaultValue="30"
                options={[
                  { value: '7', label: '7 days' },
                  { value: '30', label: '30 days' },
                  { value: '90', label: '90 days' },
                  { value: '', label: 'Until I turn it off' },
                ]}
              />
            </Field>
          </Form>
        )}
        {list.length > 0 && (
          <div className="col" style={{ gap: 4 }}>
            <h3>Links that work now</h3>
            <div className="list">
              {list.map((s) => (
                <div key={s.id} className="row between">
                  <span>
                    Made by {s.createdBy?.name ?? 'API'} <Ago at={s.createdAt} />
                    <br />
                    <span className="mut small">
                      {s.expiresAt
                        ? `Stops on ${new Date(s.expiresAt).toLocaleDateString()}`
                        : 'Works until turned off'}
                    </span>
                  </span>
                  <IconButton
                    icon={Trash2}
                    label="Turn off this link"
                    onClick={async () => {
                      await attempt(send('DELETE', `${path}/${s.id}`));
                      refresh(api);
                      notify('That link no longer works');
                    }}
                  />
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
    </Dialog>
  );
}
/** The public page behind a share link. */
export function SharePage({ token }: { token: string }) {
  const q = useGet<SharedRun>(`/shared/${token}`, { refetchInterval: 30_000 }),
    r = q.data;
  useTitle(r?.name ?? 'Test report');
  if (q.error)
    return (
      <div className="empty">
        <h1>This link does not work</h1>
        <p>{(q.error as unknown as Error).message}</p>
      </div>
    );
  if (!r) return <Loading />;
  const suites = [...new Set(r.cases.map((c) => c.suite))];
  return (
    <main className="shared">
      <header className="row">
        <Mark size={30} />
        <span className="mut">{r.project}, test report</span>
      </header>
      <div>
        <h1>{r.name}</h1>
        <p className="mut">
          Run {r.number}
          {r.environment && ` on ${r.environment}`}, started <Ago at={r.createdAt} />
          {r.finishedAt && (
            <>
              , finished <Ago at={r.finishedAt} />
            </>
          )}
        </p>
      </div>
      <Strip value={r.strip} height={90} label={stripLabel(r.counts)} />
      <div className="row" style={{ gap: '6px 22px' }}>
        <strong>
          {finished(r.counts)} of {r.counts.total} done
        </strong>
        <Tally counts={r.counts} />
      </div>
      {suites.map((s) => (
        <section key={s} className="col" style={{ gap: 4 }}>
          <h2>{s || 'No suite'}</h2>
          <div className="list">
            {r.cases
              .filter((c) => c.suite === s)
              .map((c) => (
                <div key={c.number} className="row between" style={{ flexWrap: 'nowrap' }}>
                  <span className="grow">{c.title}</span>
                  <Chip status={c.status as RunCaseStatus} />
                </div>
              ))}
          </div>
        </section>
      ))}
      <Attribution />
    </main>
  );
}
