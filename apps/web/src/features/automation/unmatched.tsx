import { useEffect, useState } from 'react';
import { Link, useSearch } from 'wouter';
import { refresh, send, useGet } from '../../api.ts';
import { useProject } from '../../context.tsx';
import { useAllCases } from '../../ui/case-picker.tsx';
import type { UnmatchedTest } from '@qore/shared/automation';
import { PRIORITIES, type CaseSummary, type Suite } from '@qore/shared/types';
import {
  Ago,
  Button,
  Chip,
  Dialog,
  Empty,
  Field,
  Form,
  Input,
  Loading,
  plural,
  Problem,
  Select,
  useToast,
} from '../../ui/index.tsx';
import { flatten } from '../../ui/suites.ts';

const words = (s: string) =>
  new Set(
    s
      .toLowerCase()
      .split(/[^\p{L}\p{N}]+/u)
      .filter((w) => w.length > 2 && !['the', 'and', 'should', 'spec', 'test'].includes(w)),
  );
/** Cases whose titles share the most words with the test, best first. */
function likely(test: string, cases: CaseSummary[]) {
  const t = words(test);
  return cases
    .map((k) => {
      const w = words(k.title),
        same = [...w].filter((x) => t.has(x)).length;
      return { k, score: w.size ? same / Math.sqrt(w.size * (t.size || 1)) : 0 };
    })
    .sort((a, b) => b.score - a.score || a.k.number - b.k.number);
}
function LinkForm({ tests, onClose }: { tests: UnmatchedTest[]; onClose(done?: boolean): void }) {
  const { api, key } = useProject(),
    { notify } = useToast(),
    cases = useAllCases(),
    [q, setQ] = useState(''),
    [pick, setPick] = useState<number | null>(null);
  const ranked = likely(tests[0].title, cases),
    shown = ranked
      .filter(({ k }) => !q || `${key}-${k.number} ${k.title}`.toLowerCase().includes(q.toLowerCase()))
      .slice(0, 40),
    best = !q && ranked[0]?.score >= 0.4 ? ranked[0].k.number : null;
  return (
    <Dialog title={tests.length === 1 ? 'Link to a case' : `Link ${tests.length} tests to a case`} onClose={onClose}>
      <Form
        submit="Link to case"
        onCancel={onClose}
        onSubmit={async () => {
          await send('POST', `${api}/automation/unmatched/link`, {
            ids: tests.map((t) => t.id),
            case: pick ?? undefined,
          });
          notify(`Linked to ${key}-${pick}`);
          refresh(api);
          onClose(true);
        }}
      >
        {(e) => (
          <>
            <p className="auto-name">
              {tests.length === 1 ? tests[0].title : 'All of these tests will report on one case.'}
            </p>
            <Field label="Find a case" error={e.case}>
              <Input
                type="search"
                value={q}
                onChange={(x) => setQ(x.target.value)}
                placeholder={`Title or ${key}-12`}
                autoFocus
              />
            </Field>
            <div className="auto-picks" role="radiogroup" aria-label="Case">
              {shown.map(({ k }) => (
                <label key={k.id} className="check">
                  <input type="radio" name="case" checked={pick === k.number} onChange={() => setPick(k.number)} />
                  <span className="grow auto-name">
                    <span className="mut">
                      {key}-{k.number}
                    </span>{' '}
                    {k.title}
                  </span>
                  {k.number === best && <span className="mut small">Similar name</span>}
                </label>
              ))}
              {!shown.length && <p className="mut">{cases.length ? 'No cases match.' : 'There are no cases yet.'}</p>}
            </div>
            <p className="mut small">Results that are waiting are added to the runs they came from.</p>
          </>
        )}
      </Form>
    </Dialog>
  );
}
function CreateForm({ tests, onClose }: { tests: UnmatchedTest[]; onClose(done?: boolean): void }) {
  const { api } = useProject(),
    { notify } = useToast(),
    suites = useGet<Suite[]>(`${api}/suites`).data;
  return (
    <Dialog title={tests.length === 1 ? 'Create a case' : `Create ${tests.length} cases`} onClose={onClose}>
      {!suites ? (
        <Loading />
      ) : (
        <Form
          submit={tests.length === 1 ? 'Create case' : `Create ${tests.length} cases`}
          onCancel={onClose}
          onSubmit={async (v) => {
            const r = await send('POST', `${api}/automation/unmatched/create`, {
              ids: tests.map((t) => t.id),
              title: v.title,
              priority: v.priority,
              ...(v.suiteId !== 'new' && { suiteId: v.suiteId || null }),
            });
            notify(`Created ${plural(r.created.length, 'case')}`);
            refresh(api);
            onClose(true);
          }}
        >
          {(e) => (
            <>
              {tests.length === 1 ? (
                <Field label="Title" error={e.title}>
                  <Input name="title" defaultValue={tests[0].title.slice(0, 300)} autoFocus />
                </Field>
              ) : (
                <p>Each case takes the name of its test. You can rename them later without losing the link.</p>
              )}
              <div className="two">
                <Field label="Suite" error={e.suiteId}>
                  <Select
                    name="suiteId"
                    options={[
                      { value: 'new', label: 'Imported from CI' },
                      { value: '', label: 'No suite' },
                      ...flatten(suites)
                        .filter((s) => s.path !== 'Imported from CI')
                        .map((s) => ({ value: s.id, label: s.path })),
                    ]}
                  />
                </Field>
                <Field label="Priority">
                  <Select name="priority" defaultValue="medium" options={PRIORITIES} />
                </Field>
              </div>
              <p className="mut small">Results that are waiting are added to the runs they came from.</p>
            </>
          )}
        </Form>
      )}
    </Dialog>
  );
}

export function Unmatched() {
  const { api, base, can } = useProject(),
    { attempt, notify } = useToast(),
    run = new URLSearchParams(useSearch()).get('run'),
    [q, setQ] = useState(''),
    [show, setShow] = useState('false'),
    [limit, setLimit] = useState(50),
    [chosen, setChosen] = useState<Set<string>>(new Set()),
    [dialog, setDialog] = useState<{ kind: 'link' | 'create'; tests: UnmatchedTest[] } | null>(null);
  const list = useGet<{ total: number; items: UnmatchedTest[] }>(
      `${api}/automation/unmatched?ignored=${show}&limit=${limit}${q && `&q=${encodeURIComponent(q)}`}${run ? `&run=${run}` : ''}`,
      { placeholderData: (p: any) => p },
    ),
    items = list.data?.items ?? [],
    picked = items.filter((t) => chosen.has(t.id)),
    edit = can('cases:write');
  useEffect(() => setChosen(new Set()), [show, q]);
  if (list.error) return <Problem error={list.error} retry={list.refetch} />;
  if (!list.data) return <Loading />;
  const ignore = async (tests: UnmatchedTest[], ignored: boolean) => {
    const ids = tests.map((t) => t.id),
      set = (on: boolean) => send('POST', `${api}/automation/unmatched/ignore`, { ids, ignored: on }).then(() => true);
    if (!(await attempt(set(ignored)))) return;
    refresh(api);
    setChosen(new Set());
    notify(`${ignored ? 'Ignored' : 'Listed again:'} ${plural(ids.length, 'test')}`, {
      label: 'Undo',
      run: () => void attempt(set(!ignored)).then(() => refresh(api)),
    });
  };
  const close = (done?: boolean) => {
    setDialog(null);
    if (done === true) setChosen(new Set());
  };
  return (
    <section className="col" style={{ gap: 16 }}>
      <p className="mut">
        These automated tests ran, but QORE doesn't know which case they belong to. Their results are kept until you
        decide.
        {run && (
          <>
            {' '}
            Showing tests from run {run}. <Link href={`${base}/automation/match`}>Show all</Link>
          </>
        )}
      </p>
      <div className="row">
        <div className="grow" style={{ minWidth: 180 }}>
          <Input
            type="search"
            aria-label="Search tests"
            placeholder="Search by name or file"
            value={q}
            onChange={(e) => setQ(e.target.value)}
          />
        </div>
        <Select
          aria-label="Show"
          value={show}
          onChange={(e) => setShow(e.target.value)}
          options={[
            { value: 'false', label: 'Waiting for a case' },
            { value: 'true', label: 'Ignored' },
          ]}
        />
      </div>
      {items.length > 0 && edit && (
        <div className="row">
          <label className="check">
            <input
              type="checkbox"
              checked={picked.length === items.length}
              ref={(e) => {
                if (e) e.indeterminate = picked.length > 0 && picked.length < items.length;
              }}
              onChange={(e) => setChosen(new Set(e.target.checked ? items.map((t) => t.id) : []))}
            />
            {picked.length ? `${picked.length} chosen` : 'Choose all shown'}
          </label>
          {picked.length > 0 &&
            (show === 'true' ? (
              <Button onClick={() => ignore(picked, false)}>Stop ignoring</Button>
            ) : (
              <>
                <Button kind="primary" onClick={() => setDialog({ kind: 'create', tests: picked })}>
                  Create {plural(picked.length, 'case')}
                </Button>
                <Button onClick={() => setDialog({ kind: 'link', tests: picked })}>Link to one case</Button>
                <Button onClick={() => ignore(picked, true)}>Ignore</Button>
              </>
            ))}
        </div>
      )}
      {items.length ? (
        <ul className="list">
          {items.map((t) => (
            <li key={t.id} className="auto-test">
              <div className="row">
                {edit && (
                  <input
                    type="checkbox"
                    aria-label={`Choose ${t.title}`}
                    checked={chosen.has(t.id)}
                    onChange={(e) => {
                      const n = new Set(chosen);
                      e.target.checked ? n.add(t.id) : n.delete(t.id);
                      setChosen(n);
                    }}
                  />
                )}
                <Chip status={t.status} />
              </div>
              <div>
                <strong className="auto-name">{t.title}</strong>
                <p className="mut small auto-name">
                  {t.file && `${t.file}, `}
                  {t.lastRun && `last in run ${t.lastRun}, `}
                  <Ago at={t.lastSeen} />
                  {t.waiting > 0 && `, ${plural(t.waiting, 'result')} waiting`}
                </p>
                {t.message && (
                  <details>
                    <summary className="small">What it said</summary>
                    <pre tabIndex={0}>{t.message}</pre>
                  </details>
                )}
              </div>
              {edit && (
                <div className="row" style={{ gap: 6 }}>
                  {t.ignored ? (
                    <Button onClick={() => ignore([t], false)}>Stop ignoring</Button>
                  ) : (
                    <>
                      <Button onClick={() => setDialog({ kind: 'link', tests: [t] })}>Link</Button>
                      <Button onClick={() => setDialog({ kind: 'create', tests: [t] })}>Create case</Button>
                      <Button kind="quiet" onClick={() => ignore([t], true)}>
                        Ignore
                      </Button>
                    </>
                  )}
                </div>
              )}
            </li>
          ))}
        </ul>
      ) : (
        <Empty title={q ? 'No tests match' : show === 'true' ? 'Nothing is ignored' : 'Every test has a case'}>
          {q
            ? 'Try fewer words.'
            : show === 'true'
              ? 'Ignore a test here when no case should follow it.'
              : 'When a report has a test QORE has not seen, it waits here.'}
        </Empty>
      )}
      {list.data.total > items.length && limit < 200 && (
        <div>
          <Button onClick={() => setLimit(200)}>Show more ({list.data.total - items.length} left)</Button>
        </div>
      )}
      {dialog?.kind === 'link' && <LinkForm tests={dialog.tests} onClose={close} />}
      {dialog?.kind === 'create' && <CreateForm tests={dialog.tests} onClose={close} />}
    </section>
  );
}
