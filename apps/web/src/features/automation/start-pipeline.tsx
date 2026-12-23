import { useState } from 'react';
import { useLocation } from 'wouter';
import { refresh, send, useGet } from '../../api.ts';
import { useProject } from '../../context.tsx';
import { type PipelineRun } from '@qore/shared/automation';
import type { Plan } from '@qore/shared/types';
import { Dialog, Empty, Field, Form, Input, Loading, Select, useToast } from '../../ui/index.tsx';
import { PROVIDER, usePipelines } from './pipeline-parts.tsx';

/** Starts a pipeline for a run that is open, or for a new one. */
export function StartPipeline({
  pipelineId,
  run,
  plan,
  onClose,
}: {
  pipelineId?: string;
  run?: number;
  plan?: Plan;
  onClose(): void;
}) {
  const { api, base } = useProject(),
    { notify } = useToast(),
    [, go] = useLocation(),
    pipelines = usePipelines().data?.filter((p) => p.connectionId),
    plans = useGet<Plan[]>(run || plan ? null : `${api}/plans`).data?.filter((p) => p.caseCount) ?? [];
  const [id, setId] = useState(pipelineId ?? ''),
    [from, setFrom] = useState(run ? 'run' : plan ? 'plan' : 'automated'),
    [planId, setPlanId] = useState(plan?.id ?? ''),
    pipe = pipelines?.find((p) => p.id === id) ?? pipelines?.[0],
    chosen = plan ?? plans.find((p) => p.id === planId) ?? plans[0];
  return (
    <Dialog title={run ? `Start a pipeline for run ${run}` : 'Start a pipeline'} onClose={onClose}>
      {!pipelines ? (
        <Loading />
      ) : !pipe ? (
        <Empty title="No pipeline can start">An admin can add one, or fix its connection, under Automation.</Empty>
      ) : (
        <Form
          submit="Start pipeline"
          onCancel={onClose}
          onSubmit={async (v) => {
            const r = await send<PipelineRun>('POST', `${api}/pipelines/${pipe.id}/start`, {
              from,
              ref: v.ref,
              ...(from === 'run' ? { runNumber: run } : { name: v.name || undefined, environment: v.environment }),
              ...(from === 'plan' && { planId: chosen?.id }),
            });
            refresh(api);
            onClose();
            notify(r.status === 'error' ? `${pipe.name} did not start. The run says why.` : `${pipe.name} started`);
            if (!run) go(`${base}/runs/${r.runNumber}`);
          }}
        >
          {(e) => (
            <>
              <Field label="Pipeline">
                <Select
                  value={pipe.id}
                  onChange={(x) => setId(x.target.value)}
                  options={pipelines.map((p) => ({ value: p.id, label: `${p.name} (${PROVIDER[p.provider]})` }))}
                />
              </Field>
              {!run && !plan && (
                <fieldset className="plainset col" style={{ gap: 2 }}>
                  <legend className="label" style={{ marginBottom: 4 }}>
                    What the new run holds
                  </legend>
                  {(
                    [
                      ['automated', 'Every automated case'],
                      ['plan', 'A test plan'],
                      ['empty', 'Only what the pipeline reports'],
                    ] as const
                  ).map(([v, l]) => (
                    <label key={v} className="check">
                      <input
                        type="radio"
                        name="from"
                        checked={from === v}
                        disabled={v === 'plan' && !plans.length}
                        onChange={() => setFrom(v)}
                      />
                      {l}
                      {v === 'plan' && !plans.length && <span className="mut small">No plans yet</span>}
                    </label>
                  ))}
                </fieldset>
              )}
              {from === 'plan' && !plan && (
                <Field label="Plan" error={e.planId}>
                  <Select
                    value={chosen?.id ?? ''}
                    onChange={(x) => setPlanId(x.target.value)}
                    options={plans.map((p) => ({ value: p.id, label: `${p.name} (${p.caseCount})` }))}
                  />
                </Field>
              )}
              {!run && (
                <div className="two">
                  <Field label="Name of the run" error={e.name}>
                    <Input name="name" placeholder={(from === 'plan' && chosen?.name) || pipe.name} />
                  </Field>
                  <Field label="Environment" error={e.environment}>
                    <Input key={pipe.id} name="environment" defaultValue={pipe.environment} placeholder="staging" />
                  </Field>
                </div>
              )}
              <Field label="Branch or tag" error={e.ref}>
                <Input key={pipe.id} name="ref" defaultValue={pipe.ref} />
              </Field>
              {pipe.runInput && (
                <p className="mut small">
                  {PROVIDER[pipe.provider]} gets the run number as <code>{pipe.runInput}</code>, so the results come
                  back to the right run.
                </p>
              )}
            </>
          )}
        </Form>
      )}
    </Dialog>
  );
}
