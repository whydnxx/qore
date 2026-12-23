import { ChevronDown, ChevronRight } from 'lucide-react';
import { useState } from 'react';
import { send, useGet } from '../api.ts';
import { useProject } from '../context.tsx';
import type { CaseSummary, Suite } from '@qore/shared/types';
import { Input } from './form.tsx';
import { flatten } from './suites.ts';

/** Every case in the project, in suite order. Loads in pages of 500. */
export function useAllCases() {
  const { api } = useProject(),
    first = useGet<{ total: number; items: CaseSummary[] }>(`${api}/cases?limit=500`);
  const more = Math.ceil((first.data?.total ?? 0) / 500) - 1;
  const rest = useGet<CaseSummary[]>(more > 0 ? `${api}/cases?limit=500&rest=${first.data!.total}` : null, {
    queryFn: async () =>
      (
        await Promise.all(
          Array.from({ length: more }, (_, i) => send('GET', `${api}/cases?limit=500&offset=${(i + 1) * 500}`)),
        )
      ).flatMap((r) => r.items),
  });
  return [...(first.data?.items ?? []), ...(rest.data ?? [])];
}
export function CasePicker({ value, onChange }: { value: Set<string>; onChange(v: Set<string>): void }) {
  const { api } = useProject(),
    suites = useGet<Suite[]>(`${api}/suites`).data ?? [],
    cases = useAllCases(),
    [open, setOpen] = useState<Set<string>>(new Set()),
    [q, setQ] = useState('');
  const match = (k: CaseSummary) =>
    !q || k.title.toLowerCase().includes(q.toLowerCase()) || k.tags.some((t) => t.toLowerCase() === q.toLowerCase());
  const groups = [
    { id: '', path: 'No suite', items: cases.filter((k) => !k.suiteId) },
    ...flatten(suites).map((s) => ({ id: s.id, path: s.path, items: cases.filter((k) => k.suiteId === s.id) })),
  ]
    .map((g) => ({ ...g, items: g.items.filter(match) }))
    .filter((g) => g.items.length);
  const set = (ids: string[], on: boolean) => {
    const n = new Set(value);
    for (const i of ids) on ? n.add(i) : n.delete(i);
    onChange(n);
  };
  return (
    <div className="picker">
      <div className="row between">
        <strong>
          {value.size} of {cases.length} cases chosen
        </strong>
        <button
          type="button"
          className="btn quiet"
          onClick={() =>
            set(
              cases.filter(match).map((k) => k.id),
              !cases.filter(match).every((k) => value.has(k.id)),
            )
          }
        >
          {cases.length && cases.filter(match).every((k) => value.has(k.id)) ? 'Clear all' : 'Choose all'}
        </button>
      </div>
      <Input
        type="search"
        aria-label="Filter cases"
        placeholder="Filter by title or tag"
        value={q}
        onChange={(e) => setQ(e.target.value)}
      />
      <div className="picker-list">
        {groups.map((g) => {
          const n = g.items.filter((k) => value.has(k.id)).length,
            shown = open.has(g.id) || !!q;
          return (
            <div key={g.id}>
              <div className="row" style={{ flexWrap: 'nowrap' }}>
                <label className="check grow">
                  <input
                    type="checkbox"
                    checked={n === g.items.length}
                    ref={(e) => {
                      if (e) e.indeterminate = n > 0 && n < g.items.length;
                    }}
                    onChange={(e) =>
                      set(
                        g.items.map((k) => k.id),
                        e.target.checked,
                      )
                    }
                  />
                  <span className="grow">{g.path}</span>
                  <span className="mut small">
                    {n} of {g.items.length}
                  </span>
                </label>
                <button
                  type="button"
                  className="fold"
                  aria-expanded={shown}
                  aria-label={`Show cases in ${g.path}`}
                  onClick={() => {
                    const o = new Set(open);
                    o.has(g.id) ? o.delete(g.id) : o.add(g.id);
                    setOpen(o);
                  }}
                >
                  {shown ? <ChevronDown size={16} /> : <ChevronRight size={16} />}
                </button>
              </div>
              {shown &&
                g.items.map((k) => (
                  <label key={k.id} className="check" style={{ paddingLeft: 28 }}>
                    <input type="checkbox" checked={value.has(k.id)} onChange={(e) => set([k.id], e.target.checked)} />
                    {k.title}
                  </label>
                ))}
            </div>
          );
        })}
        {!groups.length && <p className="mut">{q ? 'No cases match.' : 'This project has no test cases yet.'}</p>}
      </div>
    </div>
  );
}
