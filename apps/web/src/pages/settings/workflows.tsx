import { useEffect, useState } from 'react';
import { ArrowDown, ArrowUp, Plus, X } from 'lucide-react';
import { refresh, send, useGet } from '../../api.ts';
import { useWorkflows, useWorkspace } from '../../context.tsx';
import type { Workflow, WorkflowEntity } from '@qore/shared/types';
import { Button, Field, IconButton, Input, Loading, Select, useToast } from '../../ui/index.tsx';

const MEANS = { open: 'Waiting', active: 'Active', done: 'Done' };
type Counts = Record<WorkflowEntity, Record<string, number>>;

const ROW = 46,
  MID = 88,
  y = (i: number) => ROW * i + ROW / 2;
/**
 * One move between two stops, as a line and its arrowhead. The next stop is straight down. A longer jump goes round the
 * right side and a step back round the left, further out the longer it is, so lines cross as little as they can.
 */
function route(from: number, to: number, stops: number): [line: string, head: string] {
  if (to === from + 1) return [`M${MID} ${y(from) + 8}V${y(to) - 15}`, `M${MID} ${y(to) - 8}l-4.5 -8h9z`];
  const way = to > from ? 1 : -1,
    out = MID + way * (18 + Math.abs(to - from) * Math.min(17, (MID - 22) / (stops - 1))),
    x = MID + way * 8,
    bend = 12;
  return [
    `M${x} ${y(from)}H${out - way * bend}Q${out} ${y(from)} ${out} ${y(from) + way * bend}V${y(to) - way * bend}Q${out} ${y(to)} ${out - way * bend} ${y(to)}H${x + way * 7}`,
    `M${x} ${y(to)}l${way * 8} -4.5v9z`,
  ];
}
function Routes({ w, at }: { w: Workflow; at: string }) {
  const index = new Map(w.statuses.map((s, i) => [s.key, i])),
    moves = w.statuses
      .flatMap((s) => (w.transitions[s.key] ?? []).map((t) => ({ from: s, to: w.statuses[index.get(t)!] })))
      .filter((m) => m.to)
      // The chosen one's lines are drawn last, so they lie on top.
      .sort((a, b) => Number(a.from.key === at) - Number(b.from.key === at));
  return (
    <svg
      role="img"
      aria-label={moves.map((m) => `${m.from.label} to ${m.to.label}`).join(', ') || 'No moves'}
      width={MID * 2}
      height={ROW * w.statuses.length}
    >
      {moves.map((m) => {
        const [line, head] = route(index.get(m.from.key)!, index.get(m.to.key)!, w.statuses.length);
        return (
          <g key={`${m.from.key} ${m.to.key}`} className={m.from.key === at ? 'on' : ''}>
            <path d={line} />
            <path d={head} className="arrow" />
          </g>
        );
      })}
      {w.statuses.map((s, i) => (
        <g key={s.key} className="stop">
          <circle cx={MID} cy={y(i)} r={6.5} className={s.category === 'done' ? 'full' : ''} />
          {s.category === 'active' && <circle cx={MID} cy={y(i)} r={2} className="full" />}
        </g>
      ))}
    </svg>
  );
}

function WorkflowEditor({ entity, value, counts }: { entity: WorkflowEntity; value: Workflow; counts?: Counts }) {
  const { can } = useWorkspace(),
    { attempt, notify } = useToast(),
    [w, setW] = useState(value),
    [chosen, choose] = useState(value.statuses[0].key),
    edit = can('workflows:write'),
    dirty = JSON.stringify(w) !== JSON.stringify(value);
  useEffect(() => setW(value), [JSON.stringify(value)]);
  const i = Math.max(
      0,
      w.statuses.findIndex((s) => s.key === chosen),
    ),
    at = w.statuses[i],
    goes = w.transitions[at.key] ?? [];
  const change = (c: Partial<Workflow['statuses'][0]>) =>
      setW({ ...w, statuses: w.statuses.map((s) => (s === at ? { ...s, ...c } : s)) }),
    move = (by: number) => {
      const s = [...w.statuses];
      [s[i], s[i + by]] = [s[i + by], s[i]];
      setW({ ...w, statuses: s });
    },
    flip = (to: string) =>
      setW({
        ...w,
        transitions: { ...w.transitions, [at.key]: goes.includes(to) ? goes.filter((x) => x !== to) : [...goes, to] },
      });
  const add = () => {
    let n = w.statuses.length + 1;
    while (w.statuses.some((s) => s.key === `status_${n}`)) n++;
    const key = `status_${n}`;
    setW({
      statuses: [...w.statuses, { key, label: 'New status', category: 'open' }],
      transitions: { ...w.transitions, [key]: [] },
    });
    choose(key);
  };
  const remove = () => {
    setW({
      statuses: w.statuses.filter((s) => s !== at),
      transitions: Object.fromEntries(
        Object.entries(w.transitions)
          .filter(([k]) => k !== at.key)
          .map(([k, v]) => [k, v.filter((x) => x !== at.key)]),
      ),
    });
    choose(w.statuses[i ? i - 1 : 1].key);
  };
  return (
    <section className="col" style={{ gap: 14 }}>
      <div>
        <h2>{entity === 'case' ? 'Test cases' : 'Defects'}</h2>
        <p className="mut">
          New {entity === 'case' ? 'cases' : 'defects'} start as {w.statuses[0].label}.{' '}
          {entity === 'case'
            ? 'Runs of every case leave out the ones that are done.'
            : 'Defects that are done no longer count as open.'}
        </p>
      </div>
      <fieldset className="map">
        <legend>
          From <strong>{at.label || 'this status'}</strong> to
        </legend>
        <div>
          {w.statuses.map((s) => (
            <button key={s.key} type="button" aria-pressed={s === at} onClick={() => choose(s.key)}>
              <span>{s.label}</span> <small>{counts?.[entity][s.key] ?? (counts ? 0 : '')}</small>
            </button>
          ))}
        </div>
        <Routes w={w} at={at.key} />
        <div className="to">
          {w.statuses.map((s) =>
            s === at ? (
              <span key={s.key} />
            ) : (
              <label key={s.key}>
                <input type="checkbox" disabled={!edit} checked={goes.includes(s.key)} onChange={() => flip(s.key)} />
                <span>{s.label}</span>
              </label>
            ),
          )}
        </div>
      </fieldset>
      {edit && (
        <>
          <div className="stop-form">
            <Field label="Status name">
              <Input value={at.label} onChange={(e) => change({ label: e.target.value })} />
            </Field>
            <Field label="It means">
              <Select
                value={at.category}
                onChange={(e) => change({ category: e.target.value as keyof typeof MEANS })}
                options={Object.entries(MEANS).map(([value, label]) => ({ value, label }))}
              />
            </Field>
            <span className="row" style={{ gap: 0, flexWrap: 'nowrap' }}>
              <IconButton icon={ArrowUp} label={`Move ${at.label} up`} disabled={!i} onClick={() => move(-1)} />
              <IconButton
                icon={ArrowDown}
                label={`Move ${at.label} down`}
                disabled={i === w.statuses.length - 1}
                onClick={() => move(1)}
              />
              <IconButton icon={X} label={`Remove ${at.label}`} disabled={w.statuses.length < 3} onClick={remove} />
            </span>
          </div>
          <div className="row">
            <Button icon={Plus} onClick={add}>
              Add status
            </Button>
            {dirty && (
              <>
                <Button onClick={() => setW(value)}>Discard changes</Button>
                <Button
                  kind="primary"
                  onClick={async () => {
                    if (await attempt(send('PUT', `/workflows/${entity}`, w))) {
                      notify('Workflow saved');
                      refresh('/workflows');
                    }
                  }}
                >
                  Save workflow
                </Button>
              </>
            )}
          </div>
        </>
      )}
    </section>
  );
}
export function Workflows() {
  const w = useWorkflows(),
    counts = useGet<Counts>('/workflows/counts').data;
  return w ? (
    <>
      <p className="mut" style={{ maxWidth: '80ch' }}>
        Choose a status to see where it leads. A hollow stop is waiting, a ringed one is active, and a solid one is
        done.
      </p>
      <div className="cols">
        <WorkflowEditor entity="defect" value={w.defect} counts={counts} />
        <WorkflowEditor entity="case" value={w.case} counts={counts} />
      </div>
    </>
  ) : (
    <Loading />
  );
}
