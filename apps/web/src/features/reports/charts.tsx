import { useRef, useState, type PointerEvent } from 'react';
import type { ResultCounts, ResultsReport } from '@qore/shared/reports';
import { RESULT_STATUSES } from '@qore/shared/types';
import './reports.css';
import { STATUS, useWidth } from '../../ui/index.tsx';

type Day = ResultsReport['days'][number];
export const sum = (c: ResultCounts) => RESULT_STATUSES.reduce((n, s) => n + c[s], 0);
const day = (s: string) => new Date(`${s}T12:00:00`).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });

/** One bar per day, or per week once days would be too thin to read. */
export function group(days: Day[]) {
  const size = days.length > 62 ? 7 : 1,
    out: (Day & { label: string })[] = [];
  for (let i = 0; i < days.length; i += size) {
    const part = days.slice(i, i + size),
      total = { ...part[0], label: size === 1 ? day(part[0].day) : `${day(part[0].day)} to ${day(part.at(-1)!.day)}` };
    for (const d of part.slice(1))
      for (const k of ['passed', 'failed', 'blocked', 'skipped', 'opened', 'closed'] as const) total[k] += d[k];
    out.push(total);
  }
  return out;
}
const ceil = (n: number) => {
  const p = 10 ** Math.floor(Math.log10(Math.max(n, 1)));
  return Math.max(
    [1, 2, 5, 10].map((m) => m * p).find((v) => v >= n)!,
    2,
  );
};
/** Up is one thing, down is its opposite: passed over failed, or closed over opened. */
export function UpDown({
  days,
  up,
  down,
  label,
}: {
  days: Day[];
  up: { key: keyof Day; name: string; fill: string }[];
  down: { key: keyof Day; name: string; fill: string };
  label: string;
}) {
  const bars = group(days),
    [at, setAt] = useState<number | null>(null),
    box = useRef<HTMLDivElement>(null);
  const W = useWidth(box, 640),
    H = 220,
    left = 36,
    foot = 24,
    n = (b: Day, k: keyof Day) => b[k] as number;
  const top = Math.max(...bars.map((b) => up.reduce((t, u) => t + n(b, u.key), 0))),
    low = Math.max(...bars.map((b) => n(b, down.key)));
  const hi = ceil(top),
    lo = low ? Math.max(ceil(low), hi / 5) : 0,
    y = (v: number) => 8 + ((hi - v) / (hi + lo)) * (H - foot - 14),
    step = (W - left) / bars.length,
    w = Math.min(28, step * 0.72);
  const move = (e: PointerEvent) => {
    const r = e.currentTarget.getBoundingClientRect(),
      i = Math.floor((((e.clientX - r.left) / r.width) * W - left) / step);
    setAt(i >= 0 && i < bars.length ? i : null);
  };
  const b = at === null ? null : bars[at],
    every = Math.ceil(bars.length / Math.min(6, Math.max(1, Math.floor((W - left) / 60))));
  return (
    <div ref={box} className="updown" onPointerMove={move} onPointerDown={move} onPointerLeave={() => setAt(null)}>
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={label}>
        {[hi, 0, ...(lo ? [-lo] : [])].map((v) => (
          <g key={v}>
            <path d={`M${left} ${y(v)}H${W}`} stroke={v ? 'var(--line)' : 'var(--edge)'} />
            <text x="0" y={y(v) + 4} fill="var(--mut)">
              {Math.abs(v)}
            </text>
          </g>
        ))}
        {at !== null && <rect x={left + at * step} y="4" width={step} height={H - foot - 6} fill="var(--tint)" />}
        {bars.map((d, i) => {
          const x = left + i * step + (step - w) / 2;
          let v = 0;
          return (
            <g key={d.day}>
              {up.map((u) => {
                const c = n(d, u.key),
                  y1 = y(v + c),
                  h = y(v) - y1;
                v += c;
                return c ? (
                  <rect key={u.name} x={x} y={y1} width={w} height={Math.max(1, h - 1)} rx="1.5" fill={u.fill} />
                ) : null;
              })}
              {n(d, down.key) > 0 && (
                <rect
                  x={x}
                  y={y(0) + 1}
                  width={w}
                  height={Math.max(1, y(-n(d, down.key)) - y(0))}
                  rx="1.5"
                  fill={down.fill}
                />
              )}
              {i % every === 0 && (
                <text x={left + (i + 0.5) * step} y={H - 4} textAnchor="middle" fill="var(--mut)">
                  {day(d.day)}
                </text>
              )}
            </g>
          );
        })}
      </svg>
      {b && (
        <div
          className="tip"
          style={{ left: `${Math.min(76, Math.max(24, ((left + (at! + 0.5) * step) / W) * 100))}%`, top: 40 }}
        >
          {b.label}: {[...up, down].map((u) => `${n(b, u.key)} ${u.name}`).join(', ')}
        </div>
      )}
      <div className="legend">
        {[...up, down].map((u) => (
          <span key={u.name}>
            <i style={{ background: u.fill }} />
            {u.name}
          </span>
        ))}
      </div>
    </div>
  );
}
/** The same numbers as a stacked row and as text, so the colour never carries the meaning alone. */
export function Rows({ rows, head }: { rows: ({ label: string } & ResultCounts)[]; head: string }) {
  const max = Math.max(1, ...rows.map(sum));
  return (
    <div className="scroll" tabIndex={0} role="region" aria-label={head}>
      <table>
        <thead>
          <tr>
            <th>{head}</th>
            <th className="hide-s" style={{ width: '45%' }}>
              Results
            </th>
            {RESULT_STATUSES.map((s) => (
              <th key={s} className="num">
                {STATUS[s].label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.label}>
              <th scope="row">{r.label}</th>
              <td className="hide-s">
                <div className="bar-row" style={{ width: `${(sum(r) / max) * 100}%` }} aria-hidden>
                  {RESULT_STATUSES.filter((s) => r[s]).map((s) => (
                    <i key={s} className={s} style={{ flex: r[s] }} />
                  ))}
                </div>
              </td>
              {RESULT_STATUSES.map((s) => (
                <td key={s} className="num">
                  {r[s]}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
