import { useEffect, useState } from 'react';
import { refresh, send } from '../../api.ts';
import { useProject } from '../../context.tsx';
import type { RunCase, RunDetail } from '@qore/shared/types';
import type { FailureResult, SummaryResult } from '@qore/shared/ai';
import { AiButton, AiDialog, Bullets, useAi } from './parts.tsx';
import { Button, cap, Field, Tag, Textarea, useToast } from '../../ui/index.tsx';
import { DefectForm } from '../../ui/defect-form.tsx';

const CAUSE: Record<FailureResult['cause'], string> = {
  product: 'Probably a product defect',
  test: 'Probably the test itself',
  environment: 'Probably the environment',
  unclear: 'Cause unclear',
};
export function RunCasePanel({ run, item }: { run: RunDetail; item: RunCase }) {
  const { can } = useProject();
  if (!can('defects:write') || !['failed', 'blocked'].includes(item.status)) return null;
  return <Failure key={item.id} run={run} item={item} />;
}
function Failure({ run, item }: { run: RunDetail; item: RunCase }) {
  const { api } = useProject(),
    { notify } = useToast(),
    [open, setOpen] = useState(false),
    [draft, setDraft] = useState<FailureResult['defect'] | null>(null);
  return (
    <div>
      <AiButton
        label={item.status === 'blocked' ? 'Explain with AI' : 'Explain this failure'}
        onClick={() => setOpen(true)}
      />
      {open && (
        <FailureDialog
          run={run}
          item={item}
          onClose={() => setOpen(false)}
          onLog={(d) => {
            setOpen(false);
            setDraft(d);
          }}
        />
      )}
      {draft && (
        <DefectForm
          from={{ caseNumber: item.number, runNumber: run.number, variant: item.variant, ...draft }}
          onClose={() => setDraft(null)}
          onSaved={(d) => {
            notify(`BUG-${d.number} logged`);
            refresh(api);
          }}
        />
      )}
    </div>
  );
}
function FailureDialog({
  run,
  item,
  onClose,
  onLog,
}: {
  run: RunDetail;
  item: RunCase;
  onClose(): void;
  onLog(d: FailureResult['defect']): void;
}) {
  const { api, base } = useProject(),
    ai = useAi<FailureResult>(),
    r = ai.phase === 'done' ? ai.result : null,
    go = () => ai.start(`${api}/runs/${run.number}/cases/${item.number}/ai/failure?variant=${item.variant}`);
  return (
    <AiDialog title={r ? item.title : 'Explain with AI'} ai={ai} retry={go} onClose={onClose}>
      {r ? (
        <>
          <div className="col">
            <div>
              <Tag tone={r.cause === 'product' ? 'bad' : r.cause === 'unclear' ? undefined : 'warn'}>
                {CAUSE[r.cause]}
              </Tag>
            </div>
            <p className="pre">{r.explanation}</p>
          </div>
          <Bullets title="What points to it" items={r.evidence} />
          <Bullets title="Check next" items={r.checks} />
          {r.related.length > 0 && (
            <div className="col" style={{ gap: 6 }}>
              <h3>Perhaps already logged</h3>
              {r.related.map((d) => (
                <a key={d.number} href={`${base}/defects/${d.number}`} target="_blank" rel="noreferrer">
                  BUG-{d.number} {d.title}
                </a>
              ))}
            </div>
          )}
          <section className="ai-change" aria-label="Defect draft">
            <div className="row between">
              <strong>{r.defect.title}</strong>
              <Tag>{cap(r.defect.severity)}</Tag>
            </div>
            <p className="pre">{r.defect.description}</p>
          </section>
          <div className="actions">
            <Button onClick={go}>Ask again</Button>
            <Button kind="primary" onClick={() => onLog(r.defect)}>
              Edit and log defect
            </Button>
          </div>
        </>
      ) : (
        <>
          <p>
            AI reads the steps, the comment on this result, earlier results and the defects of this project. It suggests
            a likely cause and drafts a defect for you to edit.
          </p>
          {!item.comment && (
            <p className="notice">This result has no comment. The answer will be better if you say what you saw.</p>
          )}
          <div className="actions">
            <Button kind="primary" onClick={go}>
              Explain it
            </Button>
          </div>
        </>
      )}
    </AiDialog>
  );
}

const ADVICE: Record<SummaryResult['advice'], { label: string; tone: string }> = {
  ready: { label: 'Looks ready to release', tone: 'good' },
  caution: { label: 'Needs a decision before release', tone: 'warn' },
  not_ready: { label: 'Not ready to release', tone: 'bad' },
};
const asText = (r: SummaryResult) =>
  [
    `${ADVICE[r.advice].label}. ${r.summary}`,
    r.risks.length && `Risks:\n${r.risks.map((x) => `- ${x}`).join('\n')}`,
    r.next.length && `Next:\n${r.next.map((x) => `- ${x}`).join('\n')}`,
  ]
    .filter(Boolean)
    .join('\n\n');
export function RunPanel({ run }: { run: RunDetail }) {
  const { can } = useProject(),
    [open, setOpen] = useState(false);
  if (!can('comment') || run.counts.untested === run.counts.total) return null;
  return (
    <div>
      <AiButton label="Summarise with AI" onClick={() => setOpen(true)} />
      {open && <SummaryDialog run={run} onClose={() => setOpen(false)} />}
    </div>
  );
}
function SummaryDialog({ run, onClose }: { run: RunDetail; onClose(): void }) {
  const { api } = useProject(),
    { notify, attempt } = useToast(),
    ai = useAi<SummaryResult>(),
    [note, setNote] = useState(''),
    [busy, setBusy] = useState(false),
    r = ai.phase === 'done' ? ai.result : null,
    go = () => ai.start(`${api}/runs/${run.number}/ai/summary`);
  useEffect(() => {
    if (r) setNote(asText(r));
  }, [r]);
  return (
    <AiDialog
      title={`Summary of run ${run.number}`}
      ai={ai}
      retry={go}
      unsaved={r && note !== asText(r) && 'your edits'}
      onClose={onClose}
    >
      {r ? (
        <>
          <div>
            <Tag tone={ADVICE[r.advice].tone}>{ADVICE[r.advice].label}</Tag>
          </div>
          <Field label="Summary" hint="Edit it before you share it">
            <Textarea rows={14} maxLength={10_000} value={note} onChange={(e) => setNote(e.target.value)} />
          </Field>
          <div className="actions">
            <Button onClick={go}>Write it again</Button>
            <Button
              onClick={async () => {
                const ok = await navigator.clipboard?.writeText(note).then(
                  () => true,
                  () => false,
                );
                notify(ok ? 'Copied' : 'Your browser did not allow copying. Select the text and copy it.');
              }}
            >
              Copy
            </Button>
            <Button
              kind="primary"
              busy={busy}
              disabled={!note.trim()}
              onClick={async () => {
                setBusy(true);
                const ok = await attempt(send('POST', `${api}/comments/run/${run.number}`, { body: note }));
                setBusy(false);
                if (!ok) return;
                refresh(api);
                notify('Posted in the discussion of this run');
                onClose();
              }}
            >
              Post as a comment
            </Button>
          </div>
        </>
      ) : (
        <>
          <p>
            AI reads the results, comments and defects of this run and writes a short summary for whoever decides about
            the release. You can edit it before anyone sees it.
          </p>
          {run.status === 'open' && run.counts.untested > 0 && (
            <p className="notice">
              {run.counts.untested} of {run.counts.total} cases have no result yet, so this will be an interim summary.
            </p>
          )}
          <div className="actions">
            <Button kind="primary" onClick={go}>
              Write a summary
            </Button>
          </div>
        </>
      )}
    </AiDialog>
  );
}
