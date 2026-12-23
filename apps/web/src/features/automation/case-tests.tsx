import { Trash2 } from 'lucide-react';
import { useState } from 'react';
import { Link } from 'wouter';
import { refresh, send, useGet } from '../../api.ts';
import { useProject } from '../../context.tsx';
import type { CaseAutomation } from '@qore/shared/automation';
import type { CaseDetail, RunCase, RunDetail } from '@qore/shared/types';
import { RunPipelines } from './pipelines.tsx';
import { Ago, Button, Chip, Dialog, Field, Form, IconButton, Input, plural, Tag, useToast } from '../../ui/index.tsx';
import { seconds, whyFlaky } from './format.ts';

export function CaseTests({ item }: { item: CaseDetail }) {
  const { api, base, can } = useProject(),
    { attempt } = useToast(),
    path = `${api}/cases/${item.number}/automation`,
    a = useGet<CaseAutomation>(path).data,
    [add, setAdd] = useState(false);
  if (!a || (!can('cases:write') && !a.automationId && !a.recent.length)) return null;
  const tests = [...(a.automationId ? [{ id: 'main', name: a.automationId }] : []), ...a.tests];
  const unlink = async (id: string) => {
    if (await attempt(send('DELETE', `${path}/tests/${id}`).then(() => true))) refresh(api);
  };
  return (
    <section className="col" aria-label="Automated tests">
      <div className="row between">
        <h2>Automated tests</h2>
        {can('cases:write') && <Button onClick={() => setAdd(true)}>Link a test</Button>}
      </div>
      {a.flaky[0] && (
        <div className="row">
          <Tag tone="warn">Flaky</Tag>
          <span className="small">{whyFlaky(a.flaky[0])}</span>
        </div>
      )}
      {tests.length ? (
        <div className="list">
          {tests.map((t) => (
            <div key={t.id} className="row between" style={{ flexWrap: 'nowrap' }}>
              <code className="grow auto-name">{t.name}</code>
              {can('cases:write') && (
                <IconButton icon={Trash2} label={`Unlink ${t.name}`} onClick={() => unlink(t.id)} />
              )}
            </div>
          ))}
        </div>
      ) : (
        <p className="mut">
          {a.recent.length
            ? 'Matched by the case ID in the name of the test.'
            : 'No automated test covers this case yet.'}
        </p>
      )}
      {a.recent.length > 0 && (
        <details>
          <summary>Latest results</summary>
          <div className="list">
            {a.recent.map((r, i) => (
              <div key={i} className="row">
                <Chip status={r.status} />
                {r.flaky && <Tag tone="warn">On a retry</Tag>}
                <Link href={`${base}/runs/${r.runNumber}?case=${item.number}`}>Run {r.runNumber}</Link>
                <span className="mut small">
                  <Ago at={r.at} />
                  {r.durationMs !== null && `, took ${seconds(r.durationMs)}`}
                </span>
              </div>
            ))}
          </div>
        </details>
      )}
      {add && (
        <Dialog title="Link a test" onClose={() => setAdd(false)}>
          <Form
            submit="Link test"
            onCancel={() => setAdd(false)}
            onSubmit={async (v) => {
              await send('POST', `${path}/tests`, { name: v.name });
              refresh(api);
              setAdd(false);
            }}
          >
            {(e) => (
              <Field
                label="Name of the test"
                error={e.name}
                hint='The file, then " > ", then the title with its groups, exactly as in the report. Cypress tests have no file.'
              >
                <Input name="name" placeholder="cart.spec.ts > Cart › adds an item" autoFocus />
              </Field>
            )}
          </Form>
        </Dialog>
      )}
    </section>
  );
}

/** Which tests decided the result of the case on screen. */
export function RunCaseTests({ run, item }: { run: RunDetail; item: RunCase }) {
  const { api } = useProject(),
    a = useGet<CaseAutomation>(item.caseId ? `${api}/cases/${item.number}/automation?run=${run.number}` : null).data;
  if (!a?.recent.length || (a.recent.length === 1 && !a.recent[0].flaky)) return null;
  return (
    <section className="col" aria-label="Automated tests">
      <h3>Automated tests</h3>
      <div className="list">
        {a.recent.map((r) => (
          <div key={r.test} className="auto-test">
            <Chip status={r.status} />
            <div>
              <span className="auto-name">{r.test}</span>
              {r.message && (
                <details>
                  <summary className="small">What it said</summary>
                  <pre tabIndex={0}>{r.message}</pre>
                </details>
              )}
            </div>
            <span className="row small" style={{ gap: 6 }}>
              {r.flaky && <Tag tone="warn">On a retry</Tag>}
              {r.durationMs !== null && <span className="mut">{seconds(r.durationMs)}</span>}
            </span>
          </div>
        ))}
      </div>
    </section>
  );
}

export function RunAutomation({ run }: { run: RunDetail }) {
  const { api, base } = useProject(),
    n = useGet<{ total: number }>(`${api}/automation/unmatched?run=${run.number}&limit=1`).data?.total ?? 0;
  return (
    <>
      <RunPipelines run={run} />
      {n > 0 && (
        <p className="row">
          {plural(n, 'automated test')} in this run {n === 1 ? 'matches' : 'match'} no case.
          <Link href={`${base}/automation/match?run=${run.number}`}>Match {n === 1 ? 'it' : 'them'}</Link>
        </p>
      )}
    </>
  );
}
