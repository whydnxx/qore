import { Pencil, Play, Plus, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { Link } from 'wouter';
import { refresh, send, useGet } from '../api.ts';
import { useMembers, useProject, useWorkspace } from '../context.tsx';
import { Slot } from '../registry.tsx';
import { CasePicker } from '../ui/case-picker.tsx';
import { StartRun } from './runs.tsx';
import type { Plan } from '@qore/shared/types';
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
  Page,
  plural,
  Problem,
  Select,
  Strip,
  Textarea,
} from '../ui/index.tsx';
import { finished, stripLabel } from '../ui/tally.tsx';

function PlanForm({ plan, onClose }: { plan?: Plan; onClose(): void }) {
  const { api } = useProject(),
    { user } = useWorkspace(),
    people = useMembers(),
    [chosen, setChosen] = useState(new Set(plan?.caseIds ?? []));
  return (
    <Dialog wide title={plan ? 'Edit plan' : 'New plan'} onClose={onClose}>
      <Form
        submit={plan ? 'Save plan' : 'Create plan'}
        onCancel={onClose}
        onSubmit={async (v) => {
          const b = { name: v.name, description: v.description, ownerId: v.ownerId || null, caseIds: [...chosen] };
          await (plan ? send('PATCH', `${api}/plans/${plan.id}`, b) : send('POST', `${api}/plans`, b));
          refresh(api);
          onClose();
        }}
      >
        {(e) => (
          <>
            <div className="two">
              <Field label="Name" error={e.name}>
                <Input name="name" defaultValue={plan?.name} placeholder="Checkout smoke test" autoFocus />
              </Field>
              <Field label="Owner">
                <Select
                  key={people.length}
                  name="ownerId"
                  defaultValue={plan ? (plan.owner?.id ?? '') : user.id}
                  options={[{ value: '', label: 'Nobody' }, ...people.map((p) => ({ value: p.id, label: p.name }))]}
                />
              </Field>
            </div>
            <Field label="Description" error={e.description}>
              <Textarea name="description" rows={2} defaultValue={plan?.description} />
            </Field>
            <CasePicker value={chosen} onChange={setChosen} />
          </>
        )}
      </Form>
    </Dialog>
  );
}
export function PlansPage() {
  const { api, base, can } = useProject(),
    q = useGet<Plan[]>(`${api}/plans`),
    [form, setForm] = useState<{ plan?: Plan } | null>(null),
    [run, setRun] = useState<string | null>(null),
    [remove, setRemove] = useState<Plan | null>(null);
  const button = can('cases:write') && (
    <Button kind="primary" icon={Plus} onClick={() => setForm({})}>
      New plan
    </Button>
  );
  if (q.error) return <Problem error={q.error} retry={q.refetch} />;
  return (
    <Page
      title="Test plans"
      sub="A plan is a reusable set of cases. Start a run from it whenever you need one."
      actions={button}
    >
      {!q.data ? (
        <Loading />
      ) : q.data.length ? (
        <div className="list">
          {q.data.map((p) => (
            <div key={p.id} className="run-row plan">
              <div>
                <strong>{p.name}</strong>
                <p className="mut small">
                  {plural(p.caseCount, 'case')}
                  {p.owner && `, owned by ${p.owner.name}`}
                </p>
                {p.description && <p className="small">{p.description}</p>}
              </div>
              <div>
                {p.latestRun ? (
                  <>
                    <Strip value={p.latestRun.strip} height={28} label={stripLabel(p.latestRun.counts)} />
                    <Link className="small" href={`${base}/runs/${p.latestRun.number}`}>
                      Run {p.latestRun.number},{' '}
                      {p.latestRun.status === 'open'
                        ? `${finished(p.latestRun.counts)} of ${p.latestRun.counts.total} done`
                        : 'finished'}
                    </Link>
                  </>
                ) : (
                  <span className="mut small">Not run yet</span>
                )}
              </div>
              <div className="row" style={{ gap: 2, justifyContent: 'flex-end' }}>
                {can('runs:write') && (
                  <Button icon={Play} disabled={!p.caseCount} onClick={() => setRun(p.id)}>
                    Start run
                  </Button>
                )}
                <Slot name="PlanActions" props={{ plan: p }} />
                {can('cases:write') && (
                  <IconButton icon={Pencil} label={`Edit ${p.name}`} onClick={() => setForm({ plan: p })} />
                )}
                {can('delete') && <IconButton icon={Trash2} label={`Delete ${p.name}`} onClick={() => setRemove(p)} />}
              </div>
            </div>
          ))}
        </div>
      ) : (
        <Empty title="No plans yet" action={button}>
          Group the cases you test together, such as a release check or a smoke test.
        </Empty>
      )}
      {form && <PlanForm {...form} onClose={() => setForm(null)} />}
      {run && <StartRun planId={run} onClose={() => setRun(null)} />}
      {remove && (
        <Confirm
          title={`Delete ${remove.name}?`}
          body="Its test cases and past runs are kept."
          action="Delete plan"
          onClose={() => setRemove(null)}
          onConfirm={async () => {
            await send('DELETE', `${api}/plans/${remove.id}`);
            refresh(api);
          }}
        />
      )}
    </Page>
  );
}
