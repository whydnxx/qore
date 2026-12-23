import { useState } from 'react';
import { Link, useLocation } from 'wouter';
import { useGet } from '../api.ts';
import type { CaseSummary, Project } from '@qore/shared/types';
import { Dialog, Input } from '../ui/index.tsx';
import { core, extra } from './nav.ts';

export function Palette({ base, project, onClose }: { base: string; project: Project; onClose(): void }) {
  const [q, setQ] = useState(''),
    [on, setOn] = useState(0),
    [, go] = useLocation(),
    found =
      useGet<{ items: CaseSummary[] }>(
        q.trim() ? `/projects/${project.key}/cases?limit=8&q=${encodeURIComponent(q.trim())}` : null,
        { placeholderData: (p: any) => p },
      ).data?.items ?? [];
  const list = [
    ...[...core, ...extra]
      .map((p) => ({ label: p.label, hint: 'Page', to: `${base}/${p.path}` }))
      .filter((p) => p.label.toLowerCase().includes(q.toLowerCase())),
    ...(q.trim()
      ? found.map((k) => ({ label: k.title, hint: `${project.key}-${k.number}`, to: `${base}/cases/${k.number}` }))
      : []),
  ];
  return (
    <Dialog title="Go to" onClose={onClose}>
      <div className="palette">
        <Input
          autoFocus
          role="combobox"
          aria-expanded
          aria-controls="palette-list"
          aria-activedescendant={list[on] && `p${on}`}
          aria-label="Search pages and test cases"
          placeholder="Search pages and test cases"
          value={q}
          onChange={(e) => {
            setQ(e.target.value);
            setOn(0);
          }}
          onKeyDown={(e) => {
            if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
              e.preventDefault();
              setOn((o) => Math.max(0, Math.min(list.length - 1, o + (e.key === 'ArrowDown' ? 1 : -1))));
            }
            if (e.key === 'Enter' && list[on]) {
              go(list[on].to);
              onClose();
            }
          }}
        />
        <div role="listbox" id="palette-list" style={{ marginTop: 8 }}>
          {list.map((l, i) => (
            <Link
              key={l.to}
              id={`p${i}`}
              role="option"
              aria-selected={i === on}
              href={l.to}
              className={i === on ? 'on' : ''}
              onClick={onClose}
            >
              <span className="grow">{l.label}</span>
              <span className="mut small">{l.hint}</span>
            </Link>
          ))}
          {!list.length && (
            <p className="mut" style={{ padding: 12 }}>
              Nothing matches.
            </p>
          )}
        </div>
      </div>
    </Dialog>
  );
}
