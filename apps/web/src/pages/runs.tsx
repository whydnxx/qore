import { Play } from 'lucide-react';
import { useState } from 'react';
import { Link, useLocation } from 'wouter';
import { refresh, send, useGet } from '../api.ts';
import { useMembers, useProject } from '../context.tsx';
import { CasePicker } from '../ui/case-picker.tsx';
import type { Plan, RunSummary } from '@qore/shared/types';
import {
  Ago,
  Button,
  Dialog,
  Empty,
  Field,
  Form,
  Input,
  Loading,
  Page,
  Problem,
  Select,
  Strip,
  Tag,
  Textarea,
} from '../ui/index.tsx';
import { finished, stripLabel } from '../ui/tally.tsx';

export function StartRun({ planId, onClose }: { planId?: string; onClose(): void }) {
  const { api, base } = useProject(),
    [, go] = useLocation(),
    people = useMembers(),
    plans = useGet<Plan[]>(`${api}/plans`).data ?? [];
  const [source, setSource] = useState(planId ? 'plan' : 'all'),
    [plan, setPlan] = useState(planId ?? ''),
    [chosen, setChosen] = useState<Set<string>>(new Set()),
    picked = plans.find((p) => p.id === (plan || plans[0]?.id));
  return (
    <Dialog wide={source === 'cases'} title="Start a run" onClose={onClose}>
      <Form
        submit="Start run"
        onCancel={onClose}
        onSubmit={async (v) => {
          const r = await send<RunSummary>('POST', `${api}/runs`, {
            name: v.name,
            environment: v.environment,
            description: v.description,
            assigneeId: v.assigneeId || null,
            ...(source === 'plan' ? { planId: picked?.id } : source === 'cases' ? { caseIds: [...chosen] } : {}),
          });
          refresh(api);
          onClose();
          go(`${base}/runs/${r.number}`);
        }}
      >
        {(e) => (
          <>
            <fieldset className="plainset col" style={{ gap: 2 }}>
              <legend className="label" style={{ marginBottom: 4 }}>
                What to test
              </legend>
              {(
                [
                  ['all', 'Every case that is not retired'],
                  ['plan', 'A test plan'],
                  ['cases', 'Cases I choose'],
                ] as const
              ).map(([v, l]) => (
                <label key={v} className="check">
                  <input
                    type="radio"
                    name="source"
                    checked={source === v}
                    disabled={v === 'plan' && !plans.length}
                    onChange={() => setSource(v)}
                  />
                  {l}
                  {v === 'plan' && !plans.length && <span className="mut small">No plans yet</span>}
                </label>
              ))}
            </fieldset>
            {source === 'plan' && (
              <Field label="Plan">
                <Select
                  value={picked?.id ?? ''}
                  onChange={(x) => setPlan(x.target.value)}
                  options={plans.map((p) => ({ value: p.id, label: `${p.name} (${p.caseCount})` }))}
                />
              </Field>
            )}
            {source === 'cases' && <CasePicker value={chosen} onChange={setChosen} />}
            <Field label="Name" error={e.name}>
              <Input
                key={picked?.id}
                name="name"
                defaultValue={source === 'plan' ? picked?.name : ''}
                placeholder="Release 4.2 regression"
              />
            </Field>
            <div className="two">
              <Field label="Environment" error={e.environment}>
                <Input name="environment" placeholder="staging" />
              </Field>
              <Field label="Assign to">
                <Select
                  name="assigneeId"
                  options={[
                    { value: '', label: 'Nobody yet' },
                    ...people.filter((p) => p.role !== 'viewer').map((p) => ({ value: p.id, label: p.name })),
                  ]}
                />
              </Field>
            </div>
            <Field label="Notes for testers" error={e.description}>
              <Textarea name="description" rows={2} />
            </Field>
          </>
        )}
      </Form>
    </Dialog>
  );
}
export const RunRow = ({ r, base }: { r: RunSummary; base: string }) => (
  <div className="run-row">
    <div>
      <Link href={`${base}/runs/${r.number}`} style={{ fontWeight: 600 }}>
        {r.name}
      </Link>
      <p className="mut small">
        Run {r.number}
        {r.environment && ` on ${r.environment}`}, {r.source === 'ci' ? 'from CI' : `by ${r.createdBy?.name ?? 'API'}`},{' '}
        <Ago at={r.createdAt} />
      </p>
    </div>
    <Strip value={r.strip} height={34} label={stripLabel(r.counts)} />
    <div className="col" style={{ gap: 4, alignItems: 'flex-end' }}>
      {r.status === 'open' ? (
        <Tag tone="tint">
          {finished(r.counts)} of {r.counts.total} done
        </Tag>
      ) : r.counts.failed + r.counts.blocked ? (
        <Tag tone="bad">
          {r.counts.failed} failed{r.counts.blocked ? `, ${r.counts.blocked} blocked` : ''}
        </Tag>
      ) : (
        <Tag tone="good">Passed</Tag>
      )}
    </div>
  </div>
);

export function RunsPage() {
  const { api, base, can } = useProject(),
    [start, setStart] = useState(false),
    [status, setStatus] = useState(''),
    [limit, setLimit] = useState(30),
    q = useGet<RunSummary[]>(`${api}/runs?limit=${limit}${status && `&status=${status}`}`, {
      placeholderData: (p: any) => p,
    });
  const button = can('runs:write') && (
    <Button kind="primary" icon={Play} onClick={() => setStart(true)}>
      Start run
    </Button>
  );
  if (q.error) return <Problem error={q.error} retry={q.refetch} />;
  return (
    <Page
      title="Test runs"
      sub="Each run records what passed and failed, on one build at one time"
      actions={
        <>
          <Select
            aria-label="Show"
            value={status}
            onChange={(e) => setStatus(e.target.value)}
            options={[
              { value: '', label: 'All runs' },
              { value: 'open', label: 'Under way' },
              { value: 'finished', label: 'Finished' },
            ]}
          />
          {button}
        </>
      }
    >
      {!q.data ? (
        <Loading />
      ) : q.data.length ? (
        <div className="list">
          {q.data.map((r) => (
            <RunRow key={r.id} r={r} base={base} />
          ))}
          {q.data.length === limit && limit < 100 && (
            <div>
              <Button onClick={() => setLimit(100)}>Show older runs</Button>
            </div>
          )}
        </div>
      ) : (
        <Empty title={status ? 'No runs like that' : 'No runs yet'} action={!status && button}>
          {can('runs:write')
            ? 'Start one from a plan, from cases you choose, or send results from CI.'
            : 'A lead can start one.'}
        </Empty>
      )}
      {start && <StartRun onClose={() => setStart(false)} />}
    </Page>
  );
}
