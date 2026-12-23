import type { Counts, RunCaseStatus } from '@qore/shared/types';
import { STATUS } from './index.tsx';

export const order: RunCaseStatus[] = ['passed', 'failed', 'blocked', 'skipped', 'untested'];

export const stripLabel = (c: Counts) =>
  order
    .filter((s) => c[s])
    .map((s) => `${c[s]} ${STATUS[s].label.toLowerCase()}`)
    .join(', ') || 'No cases';

export const finished = (c: Counts) => c.total - c.untested;

export const Tally = ({ counts }: { counts: Counts }) => (
  <div className="tally">
    {order.map((s) => {
      const I = STATUS[s].icon;
      return (
        <span key={s} className={`t-${s}`}>
          <I size={15} strokeWidth={2.5} aria-hidden />
          <strong>{counts[s]}</strong>
          <span className="mut">{STATUS[s].label.toLowerCase()}</span>
        </span>
      );
    })}
  </div>
);
