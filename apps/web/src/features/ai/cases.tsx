import { useState } from 'react';
import { useGet } from '../../api.ts';
import { useProject } from '../../context.tsx';
import type { CaseDraft } from '../../registry.tsx';
import type { Suite } from '@qore/shared/types';
import type { CasesResult, CoverageResult, ImproveResult } from '@qore/shared/ai';
import { AiButton, AiDialog, Bullets, useAi } from './parts.tsx';
import { markShared, unmarkShared } from '@qore/shared/library';
import { Drafts, toRows, type Row } from './drafts.tsx';
import { Button, Field, plural, Select, Textarea, useToast } from '../../ui/index.tsx';
import { Steps } from '../../ui/steps.tsx';
import { suiteOptions } from '../../ui/suites.ts';

export function CasesActions({ suiteId }: { suiteId: string | null }) {
  const { can } = useProject(),
    [open, setOpen] = useState(false),
    [mode, setMode] = useState<'draft' | 'coverage'>('draft');
  if (!can('cases:write')) return null;
  const close = () => setOpen(false),
    tabs = (
      <div className="statuses" role="group" aria-label="What to do">
        <button type="button" aria-pressed={mode === 'draft'} onClick={() => setMode('draft')}>
          Draft cases
        </button>
        <button type="button" aria-pressed={mode === 'coverage'} onClick={() => setMode('coverage')}>
          Find gaps and duplicates
        </button>
      </div>
    );
  return (
    <>
      <AiButton label="Ask AI" onClick={() => setOpen(true)} />
      {open &&
        (mode === 'draft' ? (
          <DraftDialog tabs={tabs} suiteId={suiteId} onClose={close} />
        ) : (
          <CoverageDialog tabs={tabs} suiteId={suiteId} onClose={close} />
        ))}
    </>
  );
}
type DialogProps = { tabs: React.ReactNode; suiteId: string | null; onClose(): void };

function DraftDialog({ tabs, suiteId, onClose }: DialogProps) {
  const { api } = useProject(),
    ai = useAi<CasesResult>(),
    [source, setSource] = useState(''),
    [notes, setNotes] = useState(''),
    [count, setCount] = useState('8'),
    [edited, setEdited] = useState<Row[] | null>(null),
    [short, setShort] = useState(false);
  const done = ai.phase === 'done' && ai.result,
    rows = edited ?? (done ? toRows(done.cases) : []);
  const go = () => {
    if (source.trim().length < 10) return setShort(true);
    setEdited(null);
    ai.start(`${api}/ai/cases`, { source, notes, suiteId, count: Number(count) });
  };
  return (
    <AiDialog
      title={done ? 'Review the drafts' : 'Ask AI about test cases'}
      ai={ai}
      retry={go}
      unsaved={done && rows.length > 0 && plural(rows.length, 'draft')}
      onClose={onClose}
    >
      {done ? (
        <>
          <Bullets title="Worth asking about the requirement" items={done.questions} />
          {rows.length ? (
            <Drafts rows={rows} onChange={setEdited} suiteId={suiteId} onAdded={onClose} />
          ) : (
            <p>The model found nothing to add that is not covered already.</p>
          )}
          <div>
            <Button onClick={ai.stop}>Start again</Button>
          </div>
        </>
      ) : (
        <>
          {tabs}
          <Field
            label="Requirement or story"
            hint="Paste a ticket, a specification or your own words, in any language"
            error={short ? 'Paste a requirement or a story, at least a sentence.' : undefined}
          >
            <Textarea
              rows={6}
              className="ai-source"
              maxLength={60_000}
              autoFocus
              value={source}
              onChange={(e) => {
                setSource(e.target.value);
                setShort(false);
              }}
            />
          </Field>
          <Field label="Anything to focus on" hint='Optional, such as "only payment errors"'>
            <Textarea rows={2} maxLength={2000} value={notes} onChange={(e) => setNotes(e.target.value)} />
          </Field>
          <Field label="At most">
            <Select
              value={count}
              onChange={(e) => setCount(e.target.value)}
              options={['3', '5', '8', '12', '20'].map((n) => ({ value: n, label: `${n} cases` }))}
            />
          </Field>
          <div className="actions">
            <Button kind="primary" onClick={go}>
              Draft cases
            </Button>
          </div>
        </>
      )}
    </AiDialog>
  );
}

function CoverageDialog({ tabs, suiteId, onClose }: DialogProps) {
  const { api, base, key } = useProject(),
    ai = useAi<CoverageResult>(),
    suites = useGet<Suite[]>(`${api}/suites`).data ?? [],
    [suite, setSuite] = useState(suiteId ?? ''),
    [notes, setNotes] = useState(''),
    [edited, setEdited] = useState<Row[] | null>(null);
  const r = ai.phase === 'done' && ai.result,
    rows = edited ?? (r ? toRows(r.gaps) : []);
  const go = () => {
    setEdited(null);
    ai.start(`${api}/ai/coverage`, { suiteId: suite || null, notes });
  };
  return (
    <AiDialog
      title={r ? 'Gaps and duplicates' : 'Ask AI about test cases'}
      ai={ai}
      retry={go}
      unsaved={r && rows.length > 0 && plural(rows.length, 'draft')}
      onClose={onClose}
    >
      {r ? (
        <>
          {r.checked < r.total && (
            <p className="notice">
              Only the first {r.checked} of {r.total} cases fit in one request. Check one suite at a time to cover them
              all.
            </p>
          )}
          <div className="col">
            <h3>Likely duplicates</h3>
            {r.duplicates.length ? (
              r.duplicates.map((d, i) => (
                <div key={i} className="ai-pair">
                  {d.cases.map((k) => (
                    // A new tab, so the review stays open.
                    <a key={k.number} href={`${base}/cases/${k.number}`} target="_blank" rel="noreferrer">
                      {key}-{k.number} {k.title}
                    </a>
                  ))}
                  <span className="mut small">{d.why}</span>
                </div>
              ))
            ) : (
              <p className="mut">None found.</p>
            )}
          </div>
          <div className="col">
            <h3>Missing cases</h3>
            {rows.length ? (
              <Drafts
                rows={rows}
                onChange={setEdited}
                suiteId={suite || null}
                onAdded={() => r.duplicates.length || onClose()}
              />
            ) : (
              <p className="mut">{edited ? 'All added.' : 'No clear gaps found.'}</p>
            )}
          </div>
          <div>
            <Button onClick={ai.stop}>Start again</Button>
          </div>
        </>
      ) : (
        <>
          {tabs}
          <Field label="Suite to check" hint="Suites inside it are included">
            <Select
              value={suite}
              onChange={(e) => setSuite(e.target.value)}
              options={[{ value: '', label: 'The whole project' }, ...suiteOptions(suites).slice(1)]}
            />
          </Field>
          <Field label="Anything to focus on" hint='Optional, such as "what happens offline"'>
            <Textarea rows={2} maxLength={2000} value={notes} onChange={(e) => setNotes(e.target.value)} />
          </Field>
          <div className="actions">
            <Button kind="primary" onClick={go}>
              Check the cases
            </Button>
          </div>
        </>
      )}
    </AiDialog>
  );
}

const PARTS = [
  ['title', 'Use this title'],
  ['description', 'Use this description'],
  ['preconditions', 'Use this for "Before you start"'],
  ['steps', 'Use these steps'],
] as const;
type Part = (typeof PARTS)[number][0];
export function CaseTools(p: { draft: CaseDraft; apply(change: Partial<CaseDraft>): void }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <AiButton label="Improve with AI" onClick={() => setOpen(true)} />
      {open && <ImproveDialog {...p} onClose={() => setOpen(false)} />}
    </>
  );
}
function ImproveDialog({
  draft,
  apply,
  onClose,
}: {
  draft: CaseDraft;
  apply(change: Partial<CaseDraft>): void;
  onClose(): void;
}) {
  const { api } = useProject(),
    { notify } = useToast(),
    ai = useAi<ImproveResult>(),
    [notes, setNotes] = useState(''),
    [chosen, setOff] = useState<Part[] | null>(null);
  const steps = draft.steps
      .map((s) => (s.shared ? s : { action: s.action.trim(), expected: s.expected.trim() }))
      .filter((s) => s.shared || s.action || s.expected),
    back = ai.phase === 'done' && ai.result ? unmarkShared(ai.result.steps, steps) : null,
    r = back && ai.result ? { ...ai.result, steps: back.steps } : null;
  // Steps that would lose a shared step are left out unless the person ticks them.
  const now = { ...draft, steps },
    off = chosen ?? (back?.lost.length ? ['steps' as const] : []),
    changed = r ? PARTS.filter(([k]) => JSON.stringify(r[k]) !== JSON.stringify(now[k])) : [],
    used = changed.filter(([k]) => !off.includes(k));
  const go = () => {
    setOff(null);
    ai.start(`${api}/ai/improve`, {
      title: draft.title,
      description: draft.description,
      preconditions: draft.preconditions,
      steps: markShared(steps),
      notes,
    });
  };
  const show = (v: ImproveResult[Part]) =>
    typeof v === 'string' ? <p className="pre">{v || <span className="mut">Empty</span>}</p> : <Steps steps={v} />;
  return (
    <AiDialog
      title={r ? 'Review the suggestion' : 'Improve this case'}
      ai={ai}
      retry={go}
      unsaved={changed.length > 0 && 'this suggestion'}
      onClose={onClose}
    >
      {r ? (
        <>
          <Bullets title="What changed" items={r.changes} />
          {changed.map(([k, label]) => (
            <div key={k} className="ai-change">
              <label className="check">
                <input
                  type="checkbox"
                  checked={!off.includes(k)}
                  onChange={() => setOff(off.includes(k) ? off.filter((x) => x !== k) : [...off, k])}
                />
                <strong>{label}</strong>
              </label>
              {k === 'steps' && back!.lost.length > 0 && (
                <p className="notice">
                  This leaves out your shared steps {back!.lost.map((s) => `"${s.action}"`).join(', ')}. Tick it only if
                  that is what you want.
                </p>
              )}
              {show(r[k])}
              <details>
                <summary className="mut small">Compare with yours</summary>
                <div className="mut">{show(now[k])}</div>
              </details>
            </div>
          ))}
          {!changed.length && <p>The model would keep this case as it is.</p>}
          <div className="actions">
            <Button onClick={ai.stop}>Start again</Button>
            {changed.length > 0 && (
              <Button
                kind="primary"
                disabled={!used.length}
                onClick={() => {
                  apply(Object.fromEntries(used.map(([k]) => [k, r[k]])));
                  notify('Changes are in the form. Save the case to keep them.');
                  onClose();
                }}
              >
                Use in this case
              </Button>
            )}
          </div>
        </>
      ) : (
        <>
          <p>
            AI fills in missing steps and expected results, and makes vague ones clear. You choose what to use, and
            nothing is saved until you save the case.
          </p>
          <Field label="Anything to focus on" hint='Optional, such as "add the exact error messages"'>
            <Textarea rows={3} maxLength={2000} value={notes} onChange={(e) => setNotes(e.target.value)} />
          </Field>
          <div className="actions">
            <Button kind="primary" onClick={go} disabled={!draft.title.trim() && !steps.length}>
              Suggest improvements
            </Button>
          </div>
          {!draft.title.trim() && !steps.length && <p className="mut">Give the case a title or a step first.</p>}
        </>
      )}
    </AiDialog>
  );
}
