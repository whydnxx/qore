import { Download, Pencil, Printer, Save, Trash2 } from 'lucide-react';
import { useState } from 'react';
import type { ReportFilter, ResultsReport, SavedReport } from '@qore/shared/reports';
import type { Plan } from '@qore/shared/types';
import { rawRequest, refresh, send, useGet } from '../../api.ts';
import { useProject } from '../../context.tsx';
import { Link } from 'wouter';
import { Rows, UpDown } from './charts.tsx';
import {
  Button,
  cap,
  Confirm,
  Dialog,
  Empty,
  Field,
  Form,
  IconButton,
  Input,
  Loading,
  Page,
  plural,
  Problem,
  Select,
  useToast,
} from '../../ui/index.tsx';

const iso = (d: Date) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const ago = (days: number) => {
  const d = new Date();
  d.setDate(d.getDate() - days + 1);
  return iso(d);
};
const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
const PERIODS = [7, 14, 30, 90, 365];
const none = { environment: undefined, planId: undefined, source: undefined };

export function ReportsPage() {
  const { api, base, key, can } = useProject(),
    { notify, attempt } = useToast();
  const [lastDays, setLastDays] = useState<number | null>(30),
    [f, setF] = useState<ReportFilter>({ from: ago(30), to: ago(1) });
  const [at, setAt] = useState<SavedReport | null>(null),
    [form, setForm] = useState<'new' | 'edit' | null>(null),
    [remove, setRemove] = useState(false),
    [busy, setBusy] = useState(false);
  const saved = useGet<SavedReport[]>(`${api}/reports`).data ?? [],
    plans = useGet<Plan[]>(`${api}/plans`).data ?? [];
  const params = new URLSearchParams({
    ...(Object.fromEntries(Object.entries(f).filter(([, v]) => v)) as Record<string, string>),
    tz,
  });
  const q = useGet<ResultsReport>(`${api}/reports/results?${params}`, { placeholderData: (p: any) => p }),
    r = q.data;
  const period = (days: number | null) => {
    setLastDays(days);
    if (days) setF({ ...f, from: ago(days), to: ago(1) });
  };
  const show = (s: SavedReport | null) => {
    setAt(s);
    const days = s ? s.lastDays : 30;
    setLastDays(days);
    setF({
      from: days ? ago(days) : '',
      to: ago(1),
      ...none,
      ...(s?.filter ?? {}),
      ...(days && { from: ago(days), to: ago(1) }),
    });
  };
  const body = (name: string) => {
    const { from, to, ...rest } = f;
    return { name, lastDays, filter: lastDays ? rest : { from, to, ...rest } };
  };
  const download = async () => {
    setBusy(true);
    const res = await attempt(
      rawRequest(`${api}/reports/results.csv?${params}`).then((x) =>
        x.ok ? x.blob() : Promise.reject(new Error('The file could not be made. Try a shorter period.')),
      ),
    );
    if (res) {
      const a = document.createElement('a');
      a.href = URL.createObjectURL(res);
      a.download = `${key.toLowerCase()}-results-${f.from}-${f.to}.csv`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
    }
    setBusy(false);
  };
  const t = r?.totals,
    rate = t?.total ? Math.round((t.passed / t.total) * 100) : 0,
    open = r?.defects.reduce((n, d) => n + d.open, 0) ?? 0;
  return (
    <Page
      title={at?.name ?? 'Reports'}
      sub={t ? `${plural(t.total, 'result')} from ${plural(t.runs, 'run')}, covering ${plural(t.cases, 'case')}` : ' '}
      actions={
        <>
          <IconButton icon={Printer} label="Print or save as PDF" onClick={() => print()} />
          <Button icon={Download} busy={busy} disabled={!t?.total} onClick={download}>
            CSV
          </Button>
          {can('execute') && (
            <Button kind="primary" icon={Save} onClick={() => setForm('new')}>
              Save report
            </Button>
          )}
        </>
      }
    >
      <div className="report-bar">
        {saved.length > 0 && (
          <Field label="Saved report">
            <Select
              value={at?.id ?? ''}
              onChange={(e) => show(saved.find((s) => s.id === e.target.value) ?? null)}
              options={[{ value: '', label: 'None' }, ...saved.map((s) => ({ value: s.id, label: s.name }))]}
            />
          </Field>
        )}
        <Field label="Period">
          <Select
            value={lastDays ?? ''}
            onChange={(e) => period(e.target.value ? Number(e.target.value) : null)}
            options={[
              ...[...new Set([...PERIODS, ...(lastDays ? [lastDays] : [])])]
                .sort((a, b) => a - b)
                .map((n) => ({ value: String(n), label: `Last ${n} days` })),
              { value: '', label: 'Between two days' },
            ]}
          />
        </Field>
        {!lastDays && (
          <>
            <Field label="From">
              <Input
                type="date"
                value={f.from}
                max={f.to}
                onChange={(e) => e.target.value && setF({ ...f, from: e.target.value })}
              />
            </Field>
            <Field label="To">
              <Input
                type="date"
                value={f.to}
                min={f.from}
                onChange={(e) => e.target.value && setF({ ...f, to: e.target.value })}
              />
            </Field>
          </>
        )}
        <Field label="Environment">
          <Select
            value={f.environment ?? ''}
            onChange={(e) => setF({ ...f, environment: e.target.value || undefined })}
            options={[{ value: '', label: 'Any' }, ...(r?.environments ?? []).map((v) => ({ value: v, label: v }))]}
          />
        </Field>
        <Field label="Plan">
          <Select
            value={f.planId ?? ''}
            onChange={(e) => setF({ ...f, planId: e.target.value || undefined })}
            options={[{ value: '', label: 'Any' }, ...plans.map((p) => ({ value: p.id, label: p.name }))]}
          />
        </Field>
        <Field label="Recorded by">
          <Select
            value={f.source ?? ''}
            onChange={(e) => setF({ ...f, source: (e.target.value || undefined) as ReportFilter['source'] })}
            options={[
              { value: '', label: 'Anyone' },
              { value: 'manual', label: 'People' },
              { value: 'ci', label: 'CI' },
            ]}
          />
        </Field>
        {at && can('execute') && (
          <div className="row" style={{ gap: 2 }}>
            <IconButton icon={Pencil} label={`Edit ${at.name}`} onClick={() => setForm('edit')} />
            <IconButton icon={Trash2} label={`Delete ${at.name}`} onClick={() => setRemove(true)} />
          </div>
        )}
      </div>
      {q.error ? (
        <Problem error={q.error} retry={q.refetch} />
      ) : !r || !t ? (
        <Loading />
      ) : !t.total ? (
        <Empty title="No results in this period">Choose a longer period or fewer filters.</Empty>
      ) : (
        <>
          <section className="band">
            <div className="stat">
              <b>{rate}%</b>of results passed
            </div>
            <div className="stat">
              <b>{t.failed.toLocaleString()}</b>failed
            </div>
            <div className="stat">
              <b>{t.blocked.toLocaleString()}</b>blocked
            </div>
            <div className="stat">
              <b>{open}</b>
              {open === 1 ? 'open defect' : 'open defects'}
            </div>
          </section>
          <div className="cols">
            <section className="col">
              <h2>Results over time</h2>
              <UpDown
                days={r.days}
                label={`${t.passed} passed and ${t.failed} failed in this period`}
                up={[
                  { key: 'passed', name: 'passed', fill: 'var(--p)' },
                  { key: 'blocked', name: 'blocked', fill: 'var(--b)' },
                  { key: 'skipped', name: 'skipped', fill: 'var(--s)' },
                ]}
                down={{ key: 'failed', name: 'failed', fill: 'var(--f)' }}
              />
            </section>
            <section className="col">
              <h2>Defects over time</h2>
              {r.days.some((d) => d.opened || d.closed) ? (
                <UpDown
                  days={r.days}
                  label={`${r.days.reduce((n, d) => n + d.closed, 0)} closed and ${r.days.reduce((n, d) => n + d.opened, 0)} logged in this period`}
                  up={[{ key: 'closed', name: 'closed', fill: 'var(--pri-ink)' }]}
                  down={{ key: 'opened', name: 'logged', fill: 'var(--s)' }}
                />
              ) : (
                <p className="mut">No defects were logged or closed.</p>
              )}
            </section>
          </div>
          <section className="col">
            <h2>By suite</h2>
            <Rows head="Suite" rows={r.suites.map((s) => ({ ...s, label: s.name }))} />
          </section>
          <section className="col">
            <h2>By person</h2>
            <Rows head="Recorded by" rows={r.people.map((p) => ({ ...p, label: p.person?.name ?? p.via ?? 'API' }))} />
          </section>
          <div className="cols">
            <section className="col">
              <h2>Defects by severity</h2>
              {r.defects.length ? (
                <table>
                  <thead>
                    <tr>
                      <th>Severity</th>
                      <th className="num">Open</th>
                      <th className="num">Closed</th>
                    </tr>
                  </thead>
                  <tbody>
                    {r.defects.map((d) => (
                      <tr key={d.severity}>
                        <th scope="row">{cap(d.severity)}</th>
                        <td className="num">{d.open}</td>
                        <td className="num">{d.closed}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              ) : (
                <p className="mut">No defects yet.</p>
              )}
            </section>
            {r.slowest.length > 0 && (
              <section className="col">
                <h2>Slowest tests</h2>
                <table>
                  <thead>
                    <tr>
                      <th>Case</th>
                      <th className="num">Average</th>
                    </tr>
                  </thead>
                  <tbody>
                    {r.slowest.map((s) => (
                      <tr key={s.number}>
                        <th scope="row">
                          <Link href={`${base}/cases/${s.number}`}>{s.title}</Link>
                        </th>
                        <td className="num nowrap">{s.seconds} s</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </section>
            )}
          </div>
        </>
      )}
      {form && (
        <Dialog title={form === 'edit' ? 'Edit report' : 'Save this report'} onClose={() => setForm(null)}>
          <Form
            submit={form === 'edit' ? 'Save changes' : 'Save report'}
            onCancel={() => setForm(null)}
            onSubmit={async (v) => {
              const s = await send<SavedReport>(
                form === 'edit' ? 'PATCH' : 'POST',
                form === 'edit' ? `${api}/reports/${at!.id}` : `${api}/reports`,
                body(v.name),
              );
              refresh(api);
              setAt(s);
              setForm(null);
              notify(`${s.name} is saved for the team`);
            }}
          >
            {(e) => (
              <>
                <Field label="Name" error={e.name}>
                  <Input
                    name="name"
                    autoFocus
                    defaultValue={form === 'edit' ? at!.name : ''}
                    placeholder="Weekly regression"
                  />
                </Field>
                <p className="mut">
                  {form === 'edit' ? 'The period and filters on the page now replace the saved ones. ' : ''}
                  {lastDays ? `It always shows the last ${lastDays} days.` : `It shows ${f.from} to ${f.to}.`}
                </p>
              </>
            )}
          </Form>
        </Dialog>
      )}
      {remove && at && (
        <Confirm
          title={`Delete ${at.name}?`}
          body="Only the saved report goes. The results stay."
          action="Delete report"
          onClose={() => setRemove(false)}
          onConfirm={async () => {
            await send('DELETE', `${api}/reports/${at.id}`);
            show(null);
            refresh(api);
          }}
        />
      )}
    </Page>
  );
}
