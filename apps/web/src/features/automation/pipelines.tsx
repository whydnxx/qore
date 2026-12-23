import { ExternalLink, Pencil, Play, Plus, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { Link } from 'wouter';
import { refresh, send, useGet } from '../../api.ts';
import { useProject, useWorkspace } from '../../context.tsx';
import { isActive, type Pipeline, type PipelineRun } from '@qore/shared/automation';
import type { Connection, Plan, RunDetail } from '@qore/shared/types';
import { Ago, Button, Confirm, Empty, IconButton, Loading, Problem, useToast } from '../../ui/index.tsx';
import { PipelineTag, PROVIDER, usePipelines } from './pipeline-parts.tsx';
import { PipelineForm } from './pipeline-form.tsx';
import { StartPipeline } from './start-pipeline.tsx';

export function Pipelines() {
  const { api, can } = useProject(),
    { base } = useWorkspace(),
    q = usePipelines(),
    all = useGet<Connection[]>('/connections?group=tools').data,
    connections = all?.filter((c) => c.kind === 'github' || c.kind === 'gitlab');
  const [form, setForm] = useState<{ item?: Pipeline } | null>(null),
    [start, setStart] = useState<string | null>(null),
    [remove, setRemove] = useState<Pipeline | null>(null),
    edit = can('integrations:write');
  if (q.error) return <Problem error={q.error} retry={q.refetch} />;
  if (!q.data || !connections) return <Loading />;
  const add = edit && connections.length > 0 && (
    <Button kind="primary" icon={Plus} onClick={() => setForm({})}>
      New pipeline
    </Button>
  );
  return (
    <section className="col" style={{ gap: 16 }}>
      <div className="row between">
        <p className="mut grow">
          Start a GitHub Actions workflow or a GitLab pipeline from QORE, and follow it on the run.
        </p>
        {q.data.length > 0 && add}
      </div>
      {q.data.length ? (
        <div className="list">
          {q.data.map((p) => (
            <div key={p.id} className="auto-row">
              <div className="col" style={{ gap: 4 }}>
                <strong>{p.name}</strong>
                <p className="mut small">
                  {PROVIDER[p.provider]}, {p.repository}
                  {p.workflow && `, ${p.workflow}`} on {p.ref}
                </p>
                {!p.connectionId ? (
                  <p className="small">
                    Its connection was deleted. {edit ? 'Edit it to choose another.' : 'An admin can choose another.'}
                  </p>
                ) : p.last ? (
                  <LastRun x={p.last} />
                ) : (
                  <p className="mut small">Not started from QORE yet</p>
                )}
              </div>
              <div className="row" style={{ gap: 2 }}>
                {can('runs:write') && (
                  <Button icon={Play} disabled={!p.connectionId} onClick={() => setStart(p.id)}>
                    Start
                  </Button>
                )}
                {edit && (
                  <>
                    <IconButton
                      icon={Pencil}
                      label={`Edit ${p.name}`}
                      disabled={!connections.length}
                      onClick={() => setForm({ item: p })}
                    />
                    <IconButton icon={Trash2} label={`Remove ${p.name}`} onClick={() => setRemove(p)} />
                  </>
                )}
              </div>
            </div>
          ))}
        </div>
      ) : (
        <Empty
          title="No pipelines yet"
          action={
            add ||
            (edit && (
              <Link className="btn primary" href={`${base}/settings/integrations`}>
                Connect GitHub or GitLab
              </Link>
            ))
          }
        >
          {!edit
            ? 'An admin can add the ones your team uses.'
            : connections.length
              ? 'Add the workflow that runs your tests, and leads can start it from a plan or a run.'
              : 'QORE needs a connection to GitHub or GitLab first, including self-hosted ones.'}
        </Empty>
      )}
      {form && <PipelineForm {...form} connections={connections} onClose={() => setForm(null)} />}
      {start && <StartPipeline pipelineId={start} onClose={() => setStart(null)} />}
      {remove && (
        <Confirm
          title={`Remove ${remove.name}?`}
          body={`QORE can no longer start it. Nothing changes in ${PROVIDER[remove.provider]}, and past runs are kept.`}
          action="Remove pipeline"
          onClose={() => setRemove(null)}
          onConfirm={async () => {
            await send('DELETE', `${api}/pipelines/${remove.id}`);
            refresh(api);
          }}
        />
      )}
    </section>
  );
}
function LastRun({ x }: { x: PipelineRun }) {
  const { base } = useProject();
  return (
    <div className="row small" style={{ gap: 8 }}>
      <PipelineTag status={x.status} />
      <Link href={`${base}/runs/${x.runNumber}`}>Run {x.runNumber}</Link>
      <span className="mut">
        <Ago at={x.createdAt} />
      </span>
    </div>
  );
}

/** On a run: what was started for it, and how that is going. */
export function RunPipelines({ run }: { run: RunDetail }) {
  const { api, can } = useProject(),
    { attempt, notify } = useToast(),
    pipelines = usePipelines().data ?? [],
    list = useGet<PipelineRun[]>(`${api}/runs/${run.number}/pipelines`).data ?? [],
    [start, setStart] = useState<{ pipelineId?: string } | null>(null),
    [stopping, setStopping] = useState('');
  const mayStart = can('runs:write') && run.status === 'open' && pipelines.some((p) => p.connectionId);
  if (!list.length && !mayStart) return null;
  const stop = async (x: PipelineRun) => {
    setStopping(x.id);
    if (await attempt(send('POST', `${api}/pipeline-runs/${x.id}/cancel`))) notify(`Asked ${x.name} to stop`);
    setStopping('');
    refresh(api);
  };
  return (
    <section className="col" aria-label="Pipelines" style={{ gap: 6 }}>
      {list.map((x) => (
        <div key={x.id} className="col" style={{ gap: 2 }}>
          <div className="row">
            <PipelineTag status={x.status} />
            <strong>{x.name}</strong>
            <span className="mut small">
              {PROVIDER[x.provider]} on {x.ref}, <Ago at={x.createdAt} />
              {x.by && ` by ${x.by.name}`}
            </span>
            {x.url && /^https?:/.test(x.url) && (
              <a className="small row" style={{ gap: 4 }} href={x.url} target="_blank" rel="noreferrer">
                Open in {x.provider === 'github' ? 'GitHub' : 'GitLab'} <ExternalLink size={14} aria-hidden />
              </a>
            )}
            {can('runs:write') && isActive(x.status) && (
              <Button kind="quiet" busy={stopping === x.id} onClick={() => stop(x)}>
                Stop
              </Button>
            )}
            {mayStart && x === list[0] && (x.status === 'error' || x.status === 'failed') && x.pipelineId && (
              <Button kind="quiet" onClick={() => setStart({ pipelineId: x.pipelineId! })}>
                Start again
              </Button>
            )}
          </div>
          {x.error && <p className="small auto-name">{x.error}</p>}
        </div>
      ))}
      {mayStart && (
        <div>
          <Button icon={Play} onClick={() => setStart({})}>
            {list.length ? 'Start another pipeline' : 'Start a pipeline'}
          </Button>
        </div>
      )}
      {start && <StartPipeline {...start} run={run.number} onClose={() => setStart(null)} />}
    </section>
  );
}
export function PlanPipeline({ plan }: { plan: Plan }) {
  const { can } = useProject(),
    pipelines = usePipelines().data ?? [],
    [open, setOpen] = useState(false);
  if (!can('runs:write') || !plan.caseCount || !pipelines.some((p) => p.connectionId)) return null;
  return (
    <>
      <Button onClick={() => setOpen(true)}>Run in CI</Button>
      {open && <StartPipeline plan={plan} onClose={() => setOpen(false)} />}
    </>
  );
}
