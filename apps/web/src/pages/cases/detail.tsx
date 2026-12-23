import { Link } from 'wouter';
import { useGet } from '../../api.ts';
import { useProject, useWorkflows } from '../../context.tsx';
import { type CaseDetail } from '@qore/shared/types';
import { FieldValues } from '../../features/library/fields.tsx';
import { ParametersTable } from '../../features/library/parameters.tsx';
import { labelOf } from '@qore/shared/workflows';
import { cap, Chip, Loading, plural, Strip, Tag } from '../../ui/index.tsx';
import { Steps } from '../../ui/steps.tsx';

export function Detail({ number }: { number: number }) {
  const { api, base, key } = useProject(),
    w = useWorkflows(),
    q = useGet<CaseDetail>(`${api}/cases/${number}`),
    k = q.data;
  if (!k)
    return (
      <aside className="detail">
        <Loading />
      </aside>
    );
  const h = [...k.history].reverse(),
    fails = h.filter((x) => x.status === 'failed').length;
  return (
    <aside className="detail" aria-label="Selected test case">
      <div className="col" style={{ gap: 8 }}>
        <span className="mut">
          {key}-{k.number}
        </span>
        <h2 style={{ fontSize: 20 }}>{k.title}</h2>
        <div className="row" style={{ gap: 6 }}>
          <Chip status={k.lastResult} />
          <Tag tone="tint">{labelOf(w?.case, k.status)}</Tag>
          <Tag>{cap(k.priority)} priority</Tag>
        </div>
      </div>
      {k.description && <p className="pre">{k.description}</p>}
      {k.preconditions && (
        <div className="col" style={{ gap: 6 }}>
          <h3>Before you start</h3>
          <p className="mut pre">{k.preconditions}</p>
        </div>
      )}
      <div className="col">
        <h3>Steps</h3>
        <Steps steps={k.steps} />
      </div>
      <ParametersTable value={k.parameters} />
      <FieldValues value={k.custom} />
      {h.length > 0 && (
        <div className="col">
          <h3>Last {plural(h.length, 'result')}</h3>
          <Strip value={h.map((x) => x.status[0]).join('')} height={34} label={`${fails} failed of ${h.length}`} />
        </div>
      )}
      <Link className="btn primary" href={`${base}/cases/${k.number}`}>
        Open case
      </Link>
    </aside>
  );
}
