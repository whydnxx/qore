import { GripVertical } from 'lucide-react';
import { useRef } from 'react';

export interface DropTarget {
  kind: string;
  id: string;
  where: 'before' | 'after' | 'inside';
}
/**
 * A grip that moves its row. Uses pointer events rather than HTML drag and drop, which does not work by touch on most
 * phones. Rows that can take a drop have data-drop="kind:id". The arrow keys do the same without a pointer.
 */
export function DragHandle({
  label,
  count = 1,
  accept,
  onDrop,
  onStep,
  id,
}: {
  label: string;
  /** How many rows move together. */
  count?: number;
  id: string;
  /** Where the row may go over a target; empty when it may not. */
  accept(kind: string, id: string): DropTarget['where'][];
  onDrop(t: DropTarget): void;
  onStep(by: -1 | 1): void;
}) {
  const drag = useRef<{
    x: number;
    y: number;
    ghost?: HTMLElement;
    over?: HTMLElement;
    target?: DropTarget;
    stop(): void;
  } | null>(null);
  const clear = () => {
    drag.current?.over?.removeAttribute('data-over');
    if (drag.current) drag.current.over = drag.current.target = undefined;
  };
  const move = (x: number, y: number) => {
    const d = drag.current!;
    if (!d.ghost) {
      if (Math.hypot(x - d.x, y - d.y) < 5) return;
      d.ghost = document.createElement('div');
      d.ghost.className = 'drag-ghost';
      d.ghost.textContent = count > 1 ? `${count} cases` : label;
      document.body.append(d.ghost);
      document.body.classList.add('dragging');
    }
    d.ghost.style.translate = `${x + 14}px ${y + 10}px`;
    clear();
    const el = document.elementFromPoint(x, y)?.closest<HTMLElement>('[data-drop]');
    // Near the edge of a list that scrolls, keep it moving.
    let box: HTMLElement | null = el ?? null;
    while (box && !(box.scrollHeight > box.clientHeight + 1 && /auto|scroll/.test(getComputedStyle(box).overflowY)))
      box = box.parentElement;
    if (box) {
      const r = box.getBoundingClientRect();
      if (y < r.top + 48) box.scrollBy(0, -12);
      else if (y > Math.min(r.bottom, innerHeight) - 48) box.scrollBy(0, 12);
    }
    if (!el) return;
    const [kind, to] = el.dataset.drop!.split(':'),
      allowed = accept(kind, to);
    if (!allowed.length) return;
    const r = el.getBoundingClientRect(),
      at = (y - r.top) / r.height;
    const where =
      allowed.includes('inside') && (allowed.length === 1 || (at > 0.3 && at < 0.7))
        ? 'inside'
        : at < 0.5
          ? 'before'
          : 'after';
    el.dataset.over = where;
    d.over = el;
    d.target = { kind, id: to, where };
  };
  return (
    <button
      type="button"
      className="grip"
      data-grip={id}
      aria-label={`Move ${label}. Use the up and down arrow keys, or drag`}
      title="Drag to move"
      onKeyDown={(e) => {
        const by = e.key === 'ArrowUp' ? -1 : e.key === 'ArrowDown' ? 1 : 0;
        if (!by) return;
        e.preventDefault();
        onStep(by);
      }}
      onPointerDown={(e) => {
        if (e.button) return;
        const pointer = e.pointerId;
        e.currentTarget.setPointerCapture(pointer);
        const key = (k: KeyboardEvent) => {
          if (k.key === 'Escape') drag.current?.stop();
        };
        addEventListener('keydown', key);
        drag.current = {
          x: e.clientX,
          y: e.clientY,
          stop() {
            clear();
            this.ghost?.remove();
            document.body.classList.remove('dragging');
            removeEventListener('keydown', key);
            drag.current = null;
          },
        };
      }}
      onPointerMove={(e) => drag.current && move(e.clientX, e.clientY)}
      onPointerUp={() => {
        const target = drag.current?.target;
        drag.current?.stop();
        if (target) onDrop(target);
      }}
      onPointerCancel={() => drag.current?.stop()}
    >
      <GripVertical size={16} aria-hidden />
    </button>
  );
}
/** React moves the row in the page, which loses focus. Give it back so the arrow key can be pressed again. */
export const focusGrip = (id: string) =>
  requestAnimationFrame(() => document.querySelector<HTMLElement>(`[data-grip="${id}"]`)?.focus());
