import { ArrowDown, ArrowUp, Plus, Unlink, X } from 'lucide-react';
import { useRef } from 'react';
import type { Step } from '@qore/shared/types';
import { Button, IconButton, Textarea } from '../../ui/index.tsx';

export const emptyStep = (): Step => ({ action: '', expected: '' });
export const isFilled = (s: Step) => !!(s.shared || s.action.trim() || s.expected.trim());

/** The editable list of steps, for a case and for shared steps. */
export function StepsEditor({ steps, onChange }: { steps: Step[]; onChange(steps: Step[]): void }) {
  const list = useRef<HTMLOListElement>(null);
  const change = (i: number, c: Partial<Step>) => onChange(steps.map((s, n) => (n === i ? { ...s, ...c } : s)));
  const add = (at: number) => {
    onChange(steps.toSpliced(at, 0, emptyStep()));
    requestAnimationFrame(() => list.current?.children[at]?.querySelector('textarea')?.focus());
  };
  const swap = (i: number, by: number) => onChange(steps.with(i, steps[i + by]).with(i + by, steps[i]));
  const replace = (i: number, by: Step[]) => {
    const next = steps.toSpliced(i, 1, ...by);
    onChange(next.length ? next : [emptyStep()]);
  };
  const enter = (i: number) => (e: React.KeyboardEvent) => {
    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) add(i + 1);
  };
  return (
    <>
      <ol ref={list} className="col">
        {steps.map((s, i) => (
          <li key={i} className="step-edit">
            <span>{i + 1}</span>
            {s.shared ? (
              <div className="shared-step">
                <strong>{s.action}</strong>
                <span className="mut small"> shared steps</span>
                <ol>
                  {s.steps?.map((x, n) => (
                    <li key={n}>
                      {x.action}
                      {x.expected && <span className="mut"> {x.expected}</span>}
                    </li>
                  ))}
                </ol>
              </div>
            ) : (
              <>
                <Textarea
                  rows={2}
                  aria-label={`Step ${i + 1}, what to do`}
                  placeholder="What to do"
                  value={s.action}
                  onChange={(e) => change(i, { action: e.target.value })}
                  onKeyDown={enter(i)}
                />
                <Textarea
                  rows={2}
                  aria-label={`Step ${i + 1}, what should happen`}
                  placeholder="What should happen"
                  value={s.expected}
                  onChange={(e) => change(i, { expected: e.target.value })}
                  onKeyDown={enter(i)}
                />
              </>
            )}
            <div className="step-tools">
              {s.shared && (
                <IconButton
                  icon={Unlink}
                  label={`Make step ${i + 1} this case's own`}
                  onClick={() => replace(i, s.steps ?? [])}
                />
              )}
              <IconButton icon={ArrowUp} label={`Move step ${i + 1} up`} disabled={!i} onClick={() => swap(i, -1)} />
              <IconButton
                icon={ArrowDown}
                label={`Move step ${i + 1} down`}
                disabled={i === steps.length - 1}
                onClick={() => swap(i, 1)}
              />
              <IconButton icon={X} label={`Remove step ${i + 1}`} onClick={() => replace(i, [])} />
            </div>
          </li>
        ))}
      </ol>
      <div>
        <Button icon={Plus} onClick={() => add(steps.length)}>
          Add step
        </Button>
      </div>
    </>
  );
}
