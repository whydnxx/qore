import { Check, Circle, Minus, SkipForward, X, type LucideIcon } from 'lucide-react';
import { type ComponentProps, type ReactNode } from 'react';
import type { Person, RunCaseStatus } from '@qore/shared/types';
import { cx } from './text.ts';

export const STATUS: Record<
  RunCaseStatus,
  { label: string; verb: string; key: string; letter: string; icon: LucideIcon }
> = {
  passed: { label: 'Passed', verb: 'Pass', key: 'p', letter: 'p', icon: Check },
  failed: { label: 'Failed', verb: 'Fail', key: 'f', letter: 'f', icon: X },
  blocked: { label: 'Blocked', verb: 'Block', key: 'b', letter: 'b', icon: Minus },
  skipped: { label: 'Skipped', verb: 'Skip', key: 's', letter: 's', icon: SkipForward },
  untested: { label: 'Untested', verb: 'Reset', key: '', letter: 'u', icon: Circle },
};

export function Button({
  kind = 'plain',
  icon: Icon,
  busy,
  children,
  className,
  ...p
}: ComponentProps<'button'> & { kind?: 'primary' | 'plain' | 'danger' | 'quiet'; icon?: LucideIcon; busy?: boolean }) {
  return (
    <button
      type="button"
      {...p}
      disabled={p.disabled || busy}
      aria-busy={busy || undefined}
      className={cx('btn', kind, className)}
    >
      {Icon && <Icon size={17} aria-hidden />}
      {children}
    </button>
  );
}

export const IconButton = ({
  icon: Icon,
  label,
  className,
  ...p
}: Omit<ComponentProps<'button'>, 'children'> & { icon: LucideIcon; label: string }) => (
  <button type="button" {...p} aria-label={label} title={label} className={cx('icon-btn', className)}>
    <Icon size={18} aria-hidden />
  </button>
);

export const Chip = ({ status }: { status: RunCaseStatus }) => {
  const s = STATUS[status],
    Icon = s.icon;
  return (
    <span className={cx('chip', status)}>
      <Icon size={14} strokeWidth={2.6} aria-hidden />
      {s.label}
    </span>
  );
};

export const Tag = ({ children, tone }: { children: ReactNode; tone?: string }) => (
  <span className={cx('tag', tone)}>{children}</span>
);

const hues = ['#0B5D66', '#8A3B5C', '#7A4B12', '#3C4F9A', '#2F6B3A', '#6B3F8E'];

export function Avatar({ person, size = 26 }: { person: Person | null | undefined; size?: number }) {
  if (!person) return null;
  const parts = person.name.split(/\s+/),
    n = [...person.id].reduce((a, c) => a + c.charCodeAt(0), 0);
  return (
    <span
      className="avatar"
      title={person.name}
      style={{ width: size, height: size, fontSize: size * 0.4, background: hues[n % hues.length] }}
    >
      {(parts[0][0] + (parts.length > 1 ? parts.at(-1)![0] : '')).toUpperCase()}
    </span>
  );
}

const rtf = new Intl.RelativeTimeFormat('en', { numeric: 'auto' });

export function Ago({ at }: { at: string }) {
  const s = (Date.parse(at) - Date.now()) / 1000,
    a = Math.abs(s);
  const t =
    a < 45
      ? 'just now'
      : a < 3600
        ? rtf.format(Math.round(s / 60), 'minute')
        : a < 86400
          ? rtf.format(Math.round(s / 3600), 'hour')
          : a < 86400 * 7
            ? rtf.format(Math.round(s / 86400), 'day')
            : new Date(at).toLocaleDateString(undefined, {
                day: 'numeric',
                month: 'short',
                year: a > 86400 * 300 ? 'numeric' : undefined,
              });
  return (
    <time dateTime={at} title={new Date(at).toLocaleString()}>
      {t}
    </time>
  );
}

/**
 * The core strip: one bar per case, in suite order. Height and position carry the result as well as colour,
 * so a failure (which drops below the line) stands out without seeing red.
 */
export function Strip({
  value,
  height = 28,
  label,
  onPick,
  current,
}: {
  value: string;
  height?: number;
  label: string;
  onPick?(index: number): void;
  current?: number;
}) {
  let i = -1;
  const groups = value.split('|');
  // Past a few hundred cases single bars vanish, so they are drawn as one picture without buttons.
  const pick = value.length <= 400 ? onPick : undefined;
  return (
    <div
      className={cx('strip', value.length > 90 && 'dense', pick && 'pickable')}
      style={{ height }}
      role={pick ? 'group' : label ? 'img' : undefined}
      aria-label={label || undefined}
      aria-hidden={!label || undefined}
    >
      {groups.map((g, gi) => (
        <div key={gi} style={{ flexGrow: g.length }}>
          {[...g].map((k) => {
            const n = ++i,
              c = cx('bar', k, current === n && 'current');
            return pick ? (
              <button
                key={n}
                type="button"
                tabIndex={-1}
                className={c}
                aria-label={`Case ${n + 1}`}
                onClick={() => pick(n)}
              />
            ) : (
              <i key={n} className={c} />
            );
          })}
        </div>
      ))}
    </div>
  );
}

export const Mark = ({ size = 28 }: { size?: number }) => (
  <svg className="mark" role="img" aria-label="QORE" width={size} height={size} viewBox="0 0 32 32">
    <circle cx="15" cy="15" r="13" fill="#fff" />
    <path d="M4.6 11h20.8M3 16.5h24M5.6 22h18.8" stroke="#0E3238" strokeWidth="2.4" />
    <path d="M21 21l8 8" stroke="#0E3238" strokeWidth="8" />
    <path d="M22 22l7 7" stroke="#E3A008" strokeWidth="4" strokeLinecap="round" />
  </svg>
);
