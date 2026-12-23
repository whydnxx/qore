import { useState } from 'react';
import { useLocation } from 'wouter';
import { refresh, send, useGet } from '../../api.ts';
import { useProject } from '../../context.tsx';
import type { ImportSummary } from '@qore/shared/automation';
import type { RunSummary } from '@qore/shared/types';
import { Dialog, Field, Form, Input, plural, Select, useToast } from '../../ui/index.tsx';

export function UploadReport({ onClose }: { onClose(): void }) {
  const { api, base } = useProject(),
    { notify } = useToast(),
    [, go] = useLocation(),
    open = useGet<RunSummary[]>(`${api}/runs?status=open&limit=100`).data ?? [],
    [file, setFile] = useState<File | null>(null),
    [into, setInto] = useState('');
  return (
    <Dialog title="Upload a report" onClose={onClose}>
      <Form
        submit="Upload report"
        onCancel={onClose}
        onSubmit={async (v) => {
          const f = new FormData();
          if (file) f.append('file', file);
          if (into) f.append('runNumber', into);
          else {
            f.append('run', v.name);
            f.append('environment', v.environment);
          }
          f.append('createMissing', v.missing === 'create' ? 'true' : 'false');
          const r = await send<ImportSummary>('POST', `${api}/import/report`, f);
          refresh(api);
          onClose();
          notify(
            `Added ${plural(r.results, 'result')}${r.unmatched ? `. ${plural(r.unmatched, 'test')} without a case` : ''}`,
          );
          go(`${base}/runs/${r.run.number}`);
        }}
      >
        {(e) => (
          <>
            <Field
              label="Report"
              error={e.file}
              hint="JSON from Playwright, Cypress or Mocha, or JUnit XML from anything else. Up to 20 MB."
            >
              <input
                className="input"
                type="file"
                accept=".json,.xml,application/json,text/xml,application/xml"
                onChange={(x) => setFile(x.target.files?.[0] ?? null)}
              />
            </Field>
            <Field label="Add the results to">
              <Select
                value={into}
                onChange={(x) => setInto(x.target.value)}
                options={[
                  { value: '', label: 'A new run' },
                  ...open.map((r) => ({ value: String(r.number), label: `Run ${r.number}, ${r.name}` })),
                ]}
              />
            </Field>
            {!into && (
              <div className="two">
                <Field label="Name of the run" error={e.run}>
                  <Input name="name" placeholder="Automated tests" />
                </Field>
                <Field label="Environment" error={e.environment}>
                  <Input name="environment" placeholder="staging" />
                </Field>
              </div>
            )}
            <Field label="Tests that match no case">
              <Select
                name="missing"
                options={[
                  { value: 'review', label: 'Keep them for review' },
                  { value: 'create', label: 'Create a case for each' },
                ]}
              />
            </Field>
          </>
        )}
      </Form>
    </Dialog>
  );
}
