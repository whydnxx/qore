import { useState, useRef } from 'react';
import { Link } from 'wouter';
import { useGet } from '../api.ts';
import { useProject } from '../context.tsx';
import { Slot } from '../registry.tsx';
import type { Activity, Overview } from '@qore/shared/types';
import { Ago, Avatar, Button, Empty, Loading, Page, plural, Problem, Strip, useToast, useWidth } from '../ui/index.tsx';
import { finished, order, stripLabel, Tally } from '../ui/tally.tsx';

/** The page title says what the numbers mean, so nobody has to work it out. */
function headline(o: Overview): [string, string] {
  const r = o.latestRun;
  if (!r) return ['No runs yet', 'Start a run to see how your tests are doing.'];
  const c = r.counts,
    bad = c.failed + c.blocked,
    worst = [...o.suites].sort((a, b) => b.counts.failed - a.counts.failed)[0];
  const sub =
    r.status === 'open'
      ? `Run ${r.number} is under way. This page updates as results arrive.`
      : `From run ${r.number}, the latest one finished.`;
  if (!finished(c)) return [`${r.name} has just started`, sub];
  if (!bad) return [r.status === 'open' ? `Nothing has failed so far in ${r.name}` : `${r.name} passed`, sub];
  if (c.failed > 1 && worst.counts.failed > c.failed / 2)
    return [
      `${worst.name} is holding up ${r.name}`,
      `${worst.counts.failed} of the ${c.failed} failures in run ${r.number} are in ${worst.name}. ${r.status === 'open' ? 'Updates as results arrive.' : ''}`,
    ];
  return [`${plural(bad, 'case')} ${bad === 1 ? 'needs' : 'need'} attention in ${r.name}`, sub];
}

function Trend({ points }: { points: Overview['trend'] }) {
  const [at, setAt] = useState<number | null>(null),
    box = useRef<HTMLDivElement>(null);
  const W = useWidth(box, 560),
    H = 190,
    x = (i: number) => 34 + (points.length === 1 ? 0.5 : i / (points.length - 1)) * (W - 54),
    lo = Math.min(50, ...points.map((p) => Math.floor(p.passRate / 10) * 10)),
    y = (v: number) => 14 + (1 - (v - lo) / (100 - lo)) * (H - 46);
  const move = (cx: number) => {
    const r = box.current!.getBoundingClientRect(),
      px = ((cx - r.left) / r.width) * W;
    setAt(points.reduce((b, _, i) => (Math.abs(x(i) - px) < Math.abs(x(b) - px) ? i : b), 0));
  };
  const last = points.at(-1)!,
    p = at === null ? null : points[at];
  return (
    <div
      ref={box}
      style={{ position: 'relative' }}
      onPointerMove={(e) => move(e.clientX)}
      onPointerLeave={() => setAt(null)}
    >
      <svg
        viewBox={`0 0 ${W} ${H}`}
        style={{ width: '100%', display: 'block', fontSize: 13 }}
        role="img"
        aria-label={`Pass rate by run: ${points.map((q) => `run ${q.number}, ${q.passRate}%`).join('; ')}`}
      >
        {[lo, (lo + 100) / 2, 100].map((v) => (
          <g key={v}>
            <path d={`M30 ${y(v)}H${W - 10}`} stroke="var(--line)" />
            <text x="0" y={y(v) + 4} fill="var(--mut)">
              {Math.round(v)}
            </text>
          </g>
        ))}
        {p && <path d={`M${x(at!)} 10V${H - 28}`} stroke="var(--edge)" />}
        <polyline
          points={points.map((q, i) => `${x(i)},${y(q.passRate)}`).join(' ')}
          fill="none"
          stroke="var(--pri-ink)"
          strokeWidth="2"
          strokeLinejoin="round"
        />
        {points.map((q, i) => (
          <g key={q.number}>
            <circle
              cx={x(i)}
              cy={y(q.passRate)}
              r={at === i ? 6 : 4.5}
              fill="var(--pri-ink)"
              stroke="var(--bg)"
              strokeWidth="2"
            />
            <text x={x(i)} y={H - 8} textAnchor="middle" fill="var(--mut)">
              {q.number}
            </text>
          </g>
        ))}
        {!p && (
          <text
            x={x(points.length - 1)}
            y={y(last.passRate) - 12 < 12 ? y(last.passRate) + 22 : y(last.passRate) - 12}
            textAnchor="middle"
            fontWeight="600"
            fill="var(--ink)"
          >
            {last.passRate}%
          </text>
        )}
      </svg>
      {p && (
        <div
          className="tip"
          style={{
            left: `${Math.min(80, Math.max(20, (x(at!) / W) * 100))}%`,
            top: `${(y(p.passRate) / H) * 100 + 8}%`,
          }}
        >
          Run {p.number}: {p.passRate}% of {p.finished} passed
        </div>
      )}
    </div>
  );
}
export function Feed({ project, limit = 8 }: { project?: string; limit?: number }) {
  const { data = [] } = useGet<Activity[]>(`/activity?limit=${limit}${project ? `&project=${project}` : ''}`);
  return data.length ? (
    <ol className="col" style={{ gap: 16 }}>
      {data.map((a) => (
        <li key={a.id} className="comment">
          <Avatar person={{ id: a.actorId ?? 'api', name: a.actor }} size={28} />
          <div>
            <strong>{a.actor}</strong> {a.summary}
            <div className="mut small">
              <Ago at={a.at} />
            </div>
          </div>
        </li>
      ))}
    </ol>
  ) : (
    <p className="mut">Nothing has happened yet.</p>
  );
}

export function OverviewPage() {
  const { api, base, key, can } = useProject(),
    { notify } = useToast(),
    q = useGet<Overview>(`${api}/overview`),
    o = q.data;
  if (q.error) return <Problem error={q.error} retry={q.refetch} />;
  if (!o) return <Loading />;
  const [title, sub] = headline(o),
    r = o.latestRun;
  if (!r)
    return (
      <Page title={title} sub={sub}>
        <Empty
          title={o.caseCount ? 'Your first run is one step away' : 'Start with a test case'}
          action={
            <Link className="btn primary" href={o.caseCount ? `${base}/runs` : `${base}/cases`}>
              {o.caseCount ? 'Go to test runs' : 'Go to test cases'}
            </Link>
          }
        >
          {o.caseCount
            ? `You have ${plural(o.caseCount, 'case')} ready.`
            : can('cases:write')
              ? 'Write down what to check, then run it and record the result.'
              : 'Ask a lead to add test cases.'}
        </Empty>
      </Page>
    );
  const done = finished(r.counts);
  return (
    <Page
      title={title}
      sub={sub}
      actions={
        <>
          <Slot name="OverviewActions" props={{}} />
          <Button
            onClick={() =>
              navigator.clipboard.writeText(location.href).then(
                () => notify('Link copied'),
                () => notify('Copy the address from your browser instead'),
              )
            }
          >
            Copy link
          </Button>
          <Link className="btn primary" href={`${base}/runs/${r.number}`}>
            Open run {r.number}
          </Link>
        </>
      }
    >
      <section className="col">
        <Strip value={r.strip} height={110} label={stripLabel(r.counts)} />
        <Tally counts={r.counts} />
      </section>
      <section className="band">
        <div className="stat">
          <b>{done ? Math.round((r.counts.passed / done) * 100) : 0}%</b>of finished cases passed
        </div>
        <div className="stat">
          <b>
            {done} of {r.counts.total}
          </b>
          cases finished
        </div>
        <Link href={`${base}/defects`} className="stat" style={{ textDecoration: 'none' }}>
          <b>{o.openDefects}</b>open defects
        </Link>
        <div className="stat">
          <b>
            {o.automated} of {o.caseCount}
          </b>
          cases automated
        </div>
      </section>
      <div className="cols">
        <section className="col">
          <h2>Results by suite</h2>
          <div>
            {o.suites.map((s) => (
              <div key={s.name} className="stack-bar">
                <strong style={{ overflowWrap: 'anywhere' }}>{s.name}</strong>
                <div role="img" aria-label={stripLabel(s.counts)}>
                  {order
                    .filter((k) => s.counts[k])
                    .map((k) => (
                      <i key={k} className={k} title={`${s.counts[k]} ${k}`} style={{ flex: s.counts[k] }} />
                    ))}
                </div>
                <span className="mut small">
                  {s.counts.passed} of {s.counts.total} passed
                </span>
              </div>
            ))}
          </div>
        </section>
        {o.trend.length > 0 && (
          <section className="col">
            <h2>Pass rate by run</h2>
            <Trend points={o.trend} />
          </section>
        )}
        <section className="col">
          <h2>Fails most often</h2>
          {o.failing.length ? (
            <div className="list">
              {o.failing.map((f) => (
                <div key={f.number} className="row" style={{ flexWrap: 'nowrap' }}>
                  <Link href={`${base}/cases/${f.number}`} className="grow">
                    {f.title}
                  </Link>
                  <div style={{ width: 110, flex: 'none' }}>
                    <Strip value={f.strip} height={24} label={`${f.failures} failures in ${f.runs} runs`} />
                  </div>
                  <span className="mut small nowrap">
                    {f.failures} of {f.runs}
                  </span>
                </div>
              ))}
            </div>
          ) : (
            <p className="mut">No case has failed recently.</p>
          )}
        </section>
        <section className="col">
          <h2>Team activity</h2>
          <Feed project={key} />
        </section>
      </div>
    </Page>
  );
}
