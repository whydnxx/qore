import { Download, Upload } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { RequestError, rawRequest, refresh, send, useGet } from '../../api.ts';
import { useProject } from '../../context.tsx';
import { useFields } from './fields.tsx';
import { IMPORT_FORMATS, IMPORT_TARGETS, type ImportReport } from '@qore/shared/library';
import type { Suite } from '@qore/shared/types';
import { Button, cx, Dialog, Field, plural, Select, useToast } from '../../ui/index.tsx';
import { suiteOptions } from '../../ui/suites.ts';

/** Buttons beside "New case". */
export function TransferActions({ suiteId }: { suiteId: string | null }) {
  const { can } = useProject(),
    [open, setOpen] = useState<'import' | 'export' | null>(null);
  return (
    <>
      <Button icon={Download} onClick={() => setOpen('export')}>
        Export
      </Button>
      {can('cases:write') && (
        <Button icon={Upload} onClick={() => setOpen('import')}>
          Import
        </Button>
      )}
      {open === 'import' && <ImportDialog suiteId={suiteId} onClose={() => setOpen(null)} />}
      {open === 'export' && <ExportDialog suiteId={suiteId} onClose={() => setOpen(null)} />}
    </>
  );
}

function ExportDialog({ suiteId, onClose }: { suiteId: string | null; onClose(): void }) {
  const { api, key } = useProject(),
    { attempt } = useToast(),
    suites = useGet<Suite[]>(`${api}/suites`).data ?? [],
    [suite, setSuite] = useState(suiteId ?? ''),
    [busy, setBusy] = useState(false);
  const download = async (format: 'csv' | 'json') => {
    setBusy(true);
    const work = async () => {
      const r = await rawRequest(
        `${api}/export/cases?${new URLSearchParams({ format, ...(suite && { suite }) })}`,
      ).catch(() => null);
      if (!r?.ok) throw new RequestError(r?.status ?? 0, 'error', 'The file could not be made. Try again.');
      const a = document.createElement('a');
      a.href = URL.createObjectURL(await r.blob());
      a.download = `${key}-cases.${format}`;
      document.body.append(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 60_000);
      return true;
    };
    if (await attempt(work())) onClose();
    setBusy(false);
  };
  return (
    <Dialog title="Export test cases" onClose={onClose}>
      <div className="form">
        <Field label="Cases from">
          <Select
            value={suite}
            onChange={(e) => setSuite(e.target.value)}
            options={[{ value: '', label: 'Every suite' }, ...suiteOptions(suites).slice(1)]}
          />
        </Field>
        <p className="mut">
          CSV opens in Excel and Google Sheets, with a row for each step. JSON keeps everything, shared steps included.
          Both can be imported again.
        </p>
        <div className="actions">
          <Button busy={busy} onClick={() => download('json')}>
            Download JSON
          </Button>
          <Button kind="primary" busy={busy} onClick={() => download('csv')}>
            Download CSV
          </Button>
        </div>
      </div>
    </Dialog>
  );
}

function ImportDialog({ suiteId, onClose }: { suiteId: string | null; onClose(): void }) {
  const { api, key } = useProject(),
    { notify } = useToast(),
    suites = useGet<Suite[]>(`${api}/suites`).data ?? [],
    fields = useFields(key),
    input = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | null>(null),
    [into, setInto] = useState(suiteId ?? ''),
    [skip, setSkip] = useState(true),
    [mapping, setMapping] = useState<string[] | null>(null),
    [report, setReport] = useState<ImportReport | null>(null),
    [error, setError] = useState(''),
    [busy, setBusy] = useState(false),
    [over, setOver] = useState(false);
  const post = (preview: boolean) => {
    const f = new FormData();
    f.set('file', file!);
    f.set('preview', String(preview));
    f.set('suiteId', into);
    f.set('skipExisting', String(skip));
    if (mapping) f.set('mapping', JSON.stringify(mapping));
    return send<ImportReport>('POST', `${api}/import/cases`, f);
  };
  // Every choice is checked against the file right away, so the numbers shown are what the import will do.
  useEffect(() => {
    if (!file) return;
    let stale = false;
    setError('');
    setBusy(true);
    post(true)
      .then(
        (r) => {
          if (!stale) setReport(r);
        },
        (e) => {
          if (!stale) setError(e.message);
        },
      )
      .finally(() => {
        if (!stale) setBusy(false);
      });
    return () => {
      stale = true;
    };
  }, [file, into, skip, mapping]);
  const choose = (f: File | undefined) => {
    if (!f) return;
    setReport(null);
    setMapping(null);
    setFile(f);
  };
  const targets = [
    { value: '', label: 'Leave out' },
    ...Object.entries(IMPORT_TARGETS).map(([value, label]) => ({ value, label })),
    ...fields.map((f) => ({ value: `field:${f.id}`, label: f.name })),
  ];
  return (
    <Dialog wide title="Import test cases" onClose={onClose}>
      <div className="form">
        <div
          className={cx('drop', over && 'over')}
          onDragOver={(e) => {
            e.preventDefault();
            setOver(true);
          }}
          onDragLeave={() => setOver(false)}
          onDrop={(e) => {
            e.preventDefault();
            setOver(false);
            choose(e.dataTransfer.files[0]);
          }}
        >
          <input
            ref={input}
            type="file"
            className="sr"
            aria-label="File with test cases"
            tabIndex={-1}
            accept=".csv,.tsv,.txt,.xml,.json,text/csv,text/xml,application/json"
            onChange={(e) => {
              choose(e.target.files?.[0]);
              e.target.value = '';
            }}
          />
          <Button icon={Upload} onClick={() => input.current?.click()}>
            {file ? 'Choose another file' : 'Choose a file'}
          </Button>
          <span className="mut">
            {file ? (
              <>
                {file.name}
                {report && `, ${IMPORT_FORMATS[report.format]}`}
              </>
            ) : (
              'or drop it here. CSV from any tool, TestRail XML or CSV, Qase JSON or CSV, or QORE JSON, up to 20 MB.'
            )}
          </span>
        </div>
        {error && (
          <p className="form-error" role="alert">
            {error}
          </p>
        )}
        {report?.columns && (
          <section className="col" aria-label="Columns">
            <h3>What each column holds</h3>
            <div className="scroll import-map" tabIndex={0} role="region" aria-label="What each column holds">
              <table>
                <thead>
                  <tr>
                    <th>Column</th>
                    <th className="hide-s">Example</th>
                    <th>Becomes</th>
                  </tr>
                </thead>
                <tbody>
                  {report.columns.map((c, i) => (
                    <tr key={i}>
                      <th scope="row">{c.name}</th>
                      <td className="hide-s mut">{c.example || 'Empty'}</td>
                      <td>
                        <Select
                          aria-label={`${c.name} becomes`}
                          value={(mapping ?? report.columns!.map((x) => x.target))[i]}
                          onChange={(e) => {
                            const now = mapping ?? report.columns!.map((x) => x.target),
                              to = e.target.value;
                            // Only one column can be the title, so choosing it here takes it from the other.
                            setMapping(now.map((t, n) => (n === i ? to : to && to !== 'note' && t === to ? '' : t)));
                          }}
                          options={targets}
                        />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        )}
        {report && (
          <>
            <div className="two">
              <Field label="Put them in">
                <Select
                  value={into}
                  onChange={(e) => setInto(e.target.value)}
                  options={[{ value: '', label: 'Top level' }, ...suiteOptions(suites).slice(1)]}
                />
              </Field>
              <label className="check" style={{ alignSelf: 'end' }}>
                <input type="checkbox" checked={skip} onChange={(e) => setSkip(e.target.checked)} />
                Skip cases already in the same suite
              </label>
            </div>
            <section className="notice col" aria-label="What will be imported" aria-live="polite">
              <strong>
                {plural(report.total, 'case')} to add
                {report.suites > 0 && `, in ${plural(report.suites, 'new suite')}`}
              </strong>
              {report.existing > 0 && <span>{plural(report.existing, 'case')} already here will be skipped.</span>}
              {report.sample.length > 0 && (
                <ul className="col" style={{ gap: 4 }}>
                  {report.sample.map((s, i) => (
                    <li key={i}>
                      {s.title}{' '}
                      <span className="mut small">{[s.suite, plural(s.steps, 'step')].filter(Boolean).join(', ')}</span>
                    </li>
                  ))}
                  {report.total > report.sample.length && (
                    <li className="mut">and {(report.total - report.sample.length).toLocaleString()} more</li>
                  )}
                </ul>
              )}
            </section>
            {report.warnings.length > 0 && (
              <section className="col" style={{ gap: 6 }} aria-label="Worth checking">
                <h3>Worth checking</h3>
                <ul className="col bullets" style={{ gap: 4 }}>
                  {report.warnings.map((w) => (
                    <li key={w}>{w}</li>
                  ))}
                </ul>
              </section>
            )}
          </>
        )}
        <div className="actions">
          <Button onClick={onClose}>Cancel</Button>
          <Button
            kind="primary"
            busy={busy}
            disabled={!report?.total || !!error}
            onClick={async () => {
              setBusy(true);
              setError('');
              try {
                const r = await post(false);
                refresh(api);
                notify(`Imported ${plural(r.created!, 'case')}`);
                onClose();
              } catch (e) {
                setError((e as Error).message);
                setBusy(false);
              }
            }}
          >
            {report?.total ? `Import ${plural(report.total, 'case')}` : 'Import'}
          </Button>
        </div>
      </div>
    </Dialog>
  );
}
