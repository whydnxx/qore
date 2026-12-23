import type { FlakyTest } from '@qore/shared/automation';
import { cap, plural } from '../../ui/index.tsx';

export const seconds = (ms: number) =>
  ms < 950
    ? `${ms} ms`
    : ms < 60_000
      ? `${(ms / 1000).toFixed(1)} s`
      : `${Math.floor(ms / 60_000)} min ${Math.round((ms % 60_000) / 1000)} s`;

export const percent = (n: number, of: number) => (of ? Math.round((n / of) * 100) : 0);

export const whyFlaky = (f: FlakyTest) =>
  cap(
    [
      f.retried && `passed on a retry ${f.retried === 1 ? 'once' : `${f.retried} times`}`,
      f.flips > 1 && `changed result ${f.flips} times`,
    ]
      .filter(Boolean)
      .join(', '),
  ) + ` in ${plural(f.runs, 'result')}`;
