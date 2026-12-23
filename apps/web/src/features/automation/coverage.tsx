import { Link } from 'wouter';
import { useGet } from '../../api.ts';
import { useProject } from '../../context.tsx';
import type { AutomationOverview } from '@qore/shared/automation';
import { Ago, Empty, Loading, plural, Problem, Strip } from '../../ui/index.tsx';
import { percent, seconds, whyFlaky } from './format.ts';

export function Coverage() {
  const { api, base, key } = useProject(),
    q = useGet<AutomationOverview>(`${api}/automation`),
    o = q.data;
  if (q.error) return <Problem error={q.error} retry={q.refetch} />;
  if (!o) return <Loading />;
  if (!o.cases && !o.unmatched)
    return (
      <Empty
        title="Nothing automated yet"
        action={
          <Link className="btn primary" href={`${base}/automation/setup`}>
            See how to send results
          </Link>
        }
      >
        Send a report from your tests, and QORE shows what is covered and what is flaky.
      </Empty>
    );
  return (
    <div className="col" style={{ gap: 32 }}>
      {o.unmatched > 0 && (
        <div className="notice row between">
          <span>
            {plural(o.unmatched, 'automated test')} {o.unmatched === 1 ? 'has' : 'have'} no case yet.
          </span>
          <Link className="btn" href={`${base}/automation/match`}>
            Match tests
          </Link>
        </div>
      )}
      <div className="auto-cols">
        <section className="col" style={{ gap: 14 }}>
          <div>
            <h2>{percent(o.automated, o.cases)}% of cases are automated</h2>
            <p className="mut">
              {o.automated} of {plural(o.cases, 'case')}
              {o.automated > o.linked && `, ${o.automated - o.linked} of them not linked to a test yet`}
            </p>
          </div>
          <ul className="col" style={{ gap: 12 }}>
            {o.suites.map((s, i) => (
              <li key={i} className="auto-suite" title={`${percent(s.automated, s.cases)}% automated`}>
                <span className="auto-name">{s.name}</span>
                <span className="auto-meter" aria-hidden>
                  <i style={{ width: `${percent(s.automated, s.cases)}%` }} />
                </span>
                <span className="mut small num">
                  {s.automated} of {s.cases}
                </span>
              </li>
            ))}
          </ul>
        </section>
        <section className="col">
          <h2>Slowest tests</h2>
          {o.slow.length ? (
            <div className="list">
              {o.slow.map((s) => (
                <div key={s.number} className="row between" style={{ flexWrap: 'nowrap' }}>
                  <Link className="grow auto-name" href={`${base}/cases/${s.number}`}>
                    {s.title}
                  </Link>
                  <span className="nowrap">{seconds(s.durationMs)}</span>
                </div>
              ))}
            </div>
          ) : (
            <p className="mut">Shown once a report says how long tests took.</p>
          )}
        </section>
      </div>
      <section className="col">
        <div>
          <h2>Flaky tests</h2>
          <p className="mut">
            They passed on a retry, or kept changing between passing and failing, in their last 20 results.
          </p>
        </div>
        {o.flaky.length ? (
          <div className="list">
            {o.flaky.map((f) => (
              <div key={`${f.number} ${f.test}`} className="auto-row">
                <div>
                  <Link href={`${base}/cases/${f.number}`} style={{ fontWeight: 600 }}>
                    {key}-{f.number} {f.title}
                  </Link>
                  <p className="mut small">{f.test}</p>
                  <p className="small">{whyFlaky(f)}</p>
                </div>
                <div style={{ width: Math.min(160, f.runs * 8) }}>
                  <Strip value={f.strip} height={26} label={`Results, oldest first: ${whyFlaky(f)}`} />
                </div>
              </div>
            ))}
          </div>
        ) : (
          <p>None right now.</p>
        )}
      </section>
      {o.silentCount > 0 && (
        <section className="col">
          <div>
            <h2>Automated, but silent</h2>
            <p className="mut">
              {plural(o.silentCount, 'case')} marked as automated, with no automated result for 30 days.
            </p>
          </div>
          <div className="list">
            {o.silent.map((s) => (
              <div key={s.number} className="row between">
                <Link className="grow auto-name" href={`${base}/cases/${s.number}`}>
                  {key}-{s.number} {s.title}
                </Link>
                <span className="mut small">{s.lastAt ? <Ago at={s.lastAt} /> : 'Never reported'}</span>
              </div>
            ))}
            {o.silentCount > o.silent.length && (
              <p className="mut small">And {o.silentCount - o.silent.length} more.</p>
            )}
          </div>
        </section>
      )}
    </div>
  );
}
