import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';

/** Names the browser tab, so tabs, history and bookmarks can be told apart. */
export function useTitle(title: string) {
  useEffect(() => {
    document.title = `${title} - QORE`;
  }, [title]);
}

/** The width of a chart's box in pixels. Drawing at that size keeps its text at the size the styles ask for. */
export function useWidth(box: RefObject<HTMLElement | null>, start: number) {
  const [width, setWidth] = useState(start);
  useLayoutEffect(() => {
    const o = new ResizeObserver(([e]) => setWidth(Math.round(e.contentRect.width) || start));
    o.observe(box.current!);
    return () => o.disconnect();
  }, []);
  return width;
}

/** Ignores keys meant for a field, a dialog or the browser. */
export function useKeys(map: Record<string, () => void>, on = true) {
  const latest = useRef(map);
  latest.current = map;
  useEffect(() => {
    if (!on) return;
    const h = (e: KeyboardEvent) => {
      if (
        e.metaKey ||
        e.ctrlKey ||
        e.altKey ||
        document.querySelector('dialog[open]') ||
        (e.target as HTMLElement).closest?.('input, textarea, select, [contenteditable]')
      )
        return;
      const f = latest.current[e.key.toLowerCase()];
      if (f) {
        e.preventDefault();
        f();
      }
    };
    addEventListener('keydown', h);
    return () => removeEventListener('keydown', h);
  }, [on]);
}
