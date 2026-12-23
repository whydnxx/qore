import { ChevronDown, ChevronRight } from 'lucide-react';
import { useState } from 'react';
import { refresh, send, useGet, type RequestError } from '../../api.ts';
import { useProject } from '../../context.tsx';
import { CASE_TYPES, PRIORITIES, SEVERITIES, type Suite } from '@qore/shared/types';
import { CaseFields } from '../library/fields.tsx';
import type { DraftCase } from '@qore/shared/ai';
import { Button, cap, Field, Input, plural, Select, Tag, Textarea, useToast } from '../../ui/index.tsx';
import { suiteOptions } from '../../ui/suites.ts';

export type Row = DraftCase & { key: number; on: boolean; error?: string };
export const toRows = (l: DraftCase[]): Row[] => l.map((d, key) => ({ ...d, key, on: true }));

/** Drafts to read, correct, pick from and add. Added ones leave the list, so a failure halfway loses nothing. */
export function Drafts({
  rows,
  onChange,
  suiteId,
  onAdded,
}: {
  rows: Row[];
  onChange(rows: Row[]): void;
  suiteId: string | null;
  /** Called when nothing that was picked is left to add. */
  onAdded(): void;
}) {
  const { api } = useProject(),
    { notify } = useToast(),
    suites = useGet<Suite[]>(`${api}/suites`).data ?? [],
    [suite, setSuite] = useState(suiteId ?? ''),
    [open, setOpen] = useState<number | null>(null),
    [busy, setBusy] = useState(false),
    [custom, setCustom] = useState<Record<string, unknown>>({}),
    [errors, setErrors] = useState<Record<string, string>>({}),
    picked = rows.filter((r) => r.on);
  const set = (key: number, c: Partial<Row>) =>
    onChange(rows.map((r) => (r.key === key ? { ...r, ...c, error: undefined } : r)));
  const add = async () => {
    setBusy(true);
    setErrors({});
    let left = rows,
      added = 0;
    for (const { key, on, error, why, ...body } of picked)
      try {
        await send('POST', `${api}/cases`, { ...body, custom, suiteId: suite || null });
        left = left.filter((r) => r.key !== key);
        added++;
      } catch (e) {
        const x = e as RequestError;
        // Shown once beside the field, since it is the same for every draft.
        if (Object.keys(x.fields).length && Object.keys(x.fields).every((k) => k.startsWith('custom.'))) {
          setErrors(x.fields);
          break;
        }
        left = left.map((r) => (r.key === key ? { ...r, error: Object.values(x.fields)[0] ?? x.message } : r));
        if (x.status === 0 || x.status >= 500) break;
      }
    setBusy(false);
    onChange(left);
    if (added) {
      refresh(api);
      notify(`Added ${plural(added, 'case')}`);
    }
    if (added === picked.length) onAdded();
  };
  return (
    <fieldset className="plainset col" style={{ gap: 14 }} disabled={busy}>
      <ul className="ai-drafts">
        {rows.map((r, i) => (
          <li key={r.key} className={r.on ? '' : 'off'}>
            <div className="row" style={{ flexWrap: 'nowrap' }}>
              <input
                type="checkbox"
                checked={r.on}
                aria-label={`Add ${r.title}`}
                onChange={(e) => set(r.key, { on: e.target.checked })}
              />
              <Input
                aria-label={`Draft ${i + 1}, title`}
                value={r.title}
                onChange={(e) => set(r.key, { title: e.target.value })}
              />
            </div>
            {r.error && (
              <p className="error" role="alert">
                {r.error}
              </p>
            )}
            {r.why && <p className="mut small">{r.why}</p>}
            <div className="row between">
              <div className="row" style={{ gap: 6 }}>
                <Tag>{cap(r.priority)} priority</Tag>
                <Tag>{cap(r.type)}</Tag>
                <Tag>{plural(r.steps.length, 'step')}</Tag>
              </div>
              <Button
                kind="quiet"
                icon={open === r.key ? ChevronDown : ChevronRight}
                aria-expanded={open === r.key}
                aria-label={`${open === r.key ? 'Hide' : 'Show'} details of draft ${i + 1}`}
                onClick={() => setOpen(open === r.key ? null : r.key)}
              >
                Details
              </Button>
            </div>
            {open === r.key && (
              <div className="col" style={{ gap: 14 }}>
                <Field label="Description">
                  <Textarea
                    rows={2}
                    value={r.description}
                    onChange={(e) => set(r.key, { description: e.target.value })}
                  />
                </Field>
                <Field label="Before you start">
                  <Textarea
                    rows={2}
                    value={r.preconditions}
                    onChange={(e) => set(r.key, { preconditions: e.target.value })}
                  />
                </Field>
                <div className="col">
                  <h3>Steps</h3>
                  <ol className="col">
                    {r.steps.map((s, n) => {
                      const step = (c: Partial<typeof s>) =>
                        set(r.key, { steps: r.steps.map((x, m) => (m === n ? { ...x, ...c } : x)) });
                      return (
                        <li key={n} className="step-edit ai-step">
                          <span>{n + 1}</span>
                          <Textarea
                            rows={2}
                            aria-label={`Draft ${i + 1}, step ${n + 1}, what to do`}
                            value={s.action}
                            onChange={(e) => step({ action: e.target.value })}
                          />
                          <Textarea
                            rows={2}
                            aria-label={`Draft ${i + 1}, step ${n + 1}, what should happen`}
                            value={s.expected}
                            onChange={(e) => step({ expected: e.target.value })}
                          />
                        </li>
                      );
                    })}
                  </ol>
                </div>
                <div className="two">
                  <Field label="Priority">
                    <Select
                      value={r.priority}
                      options={PRIORITIES}
                      onChange={(e) => set(r.key, { priority: e.target.value as Row['priority'] })}
                    />
                  </Field>
                  <Field label="Severity">
                    <Select
                      value={r.severity}
                      options={SEVERITIES}
                      onChange={(e) => set(r.key, { severity: e.target.value as Row['severity'] })}
                    />
                  </Field>
                  <Field label="Type">
                    <Select
                      value={r.type}
                      options={CASE_TYPES}
                      onChange={(e) => set(r.key, { type: e.target.value as Row['type'] })}
                    />
                  </Field>
                </div>
                {r.tags.length > 0 && (
                  <div className="row" style={{ gap: 6 }}>
                    {r.tags.map((t) => (
                      <button
                        key={t}
                        type="button"
                        className="tag"
                        aria-label={`Remove tag ${t}`}
                        onClick={() => set(r.key, { tags: r.tags.filter((x) => x !== t) })}
                      >
                        {t} ×
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}
          </li>
        ))}
      </ul>
      <Field label="Add them to">
        <Select value={suite} onChange={(e) => setSuite(e.target.value)} options={suiteOptions(suites)} />
      </Field>
      {/* A case cannot be saved without these. One answer covers every draft, and each case can be changed later. */}
      <CaseFields
        requiredOnly
        errors={errors}
        value={custom}
        onChange={(v) => {
          setCustom(v);
          setErrors({});
        }}
        disabled={busy}
      />
      <div className="actions">
        <Button kind="primary" busy={busy} disabled={!picked.length} onClick={add}>
          {picked.length ? `Add ${plural(picked.length, 'case')}` : 'Pick a case to add'}
        </Button>
      </div>
    </fieldset>
  );
}
