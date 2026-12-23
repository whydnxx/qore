import { useState } from 'react';
import { queryClient, refresh, send, useGet } from '../../api.ts';
import { Connections } from '../../ui/connections.tsx';
import type { Connection } from '@qore/shared/types';
import { AI_KINDS, type AiModels, type AiSettings, type AiUsage } from '@qore/shared/ai';
import { Ago, Button, Field, Form, Input, Loading, plural, Problem, Select, Tag, useToast } from '../../ui/index.tsx';

const n = (x: number) => x.toLocaleString();
export function AiSettingsPage() {
  const q = useGet<AiSettings>('/ai/settings'),
    list = useGet<Connection[]>('/connections?group=ai').data,
    { attempt, notify } = useToast(),
    s = q.data;
  if (q.error) return <Problem error={q.error} retry={q.refetch} />;
  if (!s || !list) return <Loading />;
  return (
    <div className="col ai-settings">
      <label className="check">
        <input
          type="checkbox"
          checked={s.enabled}
          onChange={async (e) => {
            const enabled = e.target.checked;
            queryClient.setQueryData<AiSettings>(['/ai/settings'], (x) => x && { ...x, enabled });
            if (await attempt(send('PATCH', '/ai/settings', { enabled })))
              notify(enabled ? 'AI is on' : 'AI is off for everyone in this workspace');
            refresh('/ai');
          }}
        />
        <span>
          <strong>Use AI in this workspace</strong>
          <br />
          <span className="mut">
            When it is off, the buttons disappear and nothing is sent to an AI service. Keys are kept.
          </span>
        </span>
      </label>
      {s.enabled && (
        <>
          <Connections
            group="ai"
            title="AI services"
            about="QORE sends text only to the service you choose, with your own key. Keys are stored encrypted."
            extra={(c) => c.id === s.connectionId && <Tag tone="tint">In use</Tag>}
          />
          {list.length > 0 && <ModelForm key={list.map((c) => c.id).join()} settings={s} connections={list} />}
        </>
      )}
      <Usage limit={s.monthlyTokenLimit} />
    </div>
  );
}
const OTHER = '__other';
function ModelForm({ settings: s, connections }: { settings: AiSettings; connections: Connection[] }) {
  const { notify } = useToast(),
    [conn, setConn] = useState(s.connectionId ?? connections[0].id),
    [picked, setPicked] = useState<string | null>(null),
    q = useGet<AiModels>(`/ai/connections/${conn}/models`, { staleTime: 5 * 60_000, retry: false });
  const kept = conn === s.connectionId ? s.model : null,
    models = q.data?.models ?? [],
    chosen = picked ?? kept ?? q.data?.suggested ?? '',
    // A model that is saved but no longer listed still shows, so opening this page never changes it.
    options = [
      ...(chosen && chosen !== OTHER && !models.some((m) => m.id === chosen) ? [{ id: chosen, label: chosen }] : []),
      ...models,
    ];
  return (
    <section className="col">
      <h2>Model and limits</h2>
      {!s.model && <p className="notice">Choose a model and save, and AI is ready to use.</p>}
      <Form
        className="ai-form"
        submit="Save AI settings"
        onSubmit={async (v) => {
          await send('PATCH', '/ai/settings', {
            connectionId: conn,
            // Missing while the list loads, and then the saved model stays.
            model: v.typed ?? v.model,
            language: v.language,
            monthlyTokenLimit: v.limit ? Number(v.limit) : null,
          });
          setPicked(null);
          refresh('/ai');
          notify('AI settings saved');
        }}
      >
        {(e) => (
          <>
            <Field label="Service" error={e.connectionId}>
              <Select
                value={conn}
                onChange={(x) => {
                  setConn(x.target.value);
                  setPicked(null);
                }}
                options={connections.map((c) => ({ value: c.id, label: c.name }))}
              />
            </Field>
            {q.isLoading ? (
              <p className="mut" role="status">
                Asking the service for its models
              </p>
            ) : q.error || chosen === OTHER ? (
              <Field
                label="Model"
                error={e.model}
                hint={q.error ? `The list did not load. ${q.error.message}` : 'The exact name the service uses'}
              >
                <Input name="typed" key={conn} defaultValue={kept ?? ''} />
              </Field>
            ) : (
              <Field
                label="Model"
                error={e.model}
                hint="Larger models write better cases. Smaller ones cost less and answer sooner."
              >
                <Select
                  name="model"
                  value={chosen}
                  onChange={(x) => setPicked(x.target.value)}
                  options={[
                    ...(chosen ? [] : [{ value: '', label: 'Choose a model' }]),
                    ...options.map((m) => ({ value: m.id, label: m.label })),
                    { value: OTHER, label: 'Type another name' },
                  ]}
                />
              </Field>
            )}
            <Field
              label="Write in"
              error={e.language}
              hint="Leave empty to follow the language of the text it is given"
            >
              <Input name="language" defaultValue={s.language} placeholder="Indonesian" list="ai-languages" />
            </Field>
            <datalist id="ai-languages">
              {['English', 'Indonesian', 'Malay', 'Japanese', 'Spanish', 'German', 'French', 'Portuguese'].map((l) => (
                <option key={l} value={l} />
              ))}
            </datalist>
            <Field
              label="Most tokens per month"
              error={e.monthlyTokenLimit}
              hint="Leave empty for no limit. New requests stop when it is reached, so the last one can go a little over."
            >
              <Input name="limit" type="number" min={1000} step={1000} defaultValue={s.monthlyTokenLimit ?? ''} />
            </Field>
          </>
        )}
      </Form>
    </section>
  );
}
function Usage({ limit }: { limit: number | null }) {
  const [days, setDays] = useState('30'),
    [all, setAll] = useState(false),
    u = useGet<AiUsage>(`/ai/usage?days=${days}`).data;
  if (!u) return <Loading />;
  const state = { running: 'Running', done: 'Done', failed: 'Failed', stopped: 'Stopped' };
  return (
    <section className="col" style={{ gap: 18 }}>
      <div className="row between">
        <h2>Usage</h2>
        <Select
          aria-label="Period"
          value={days}
          onChange={(e) => setDays(e.target.value)}
          options={[
            { value: '7', label: 'Last 7 days' },
            { value: '30', label: 'Last 30 days' },
            { value: '90', label: 'Last 90 days' },
          ]}
        />
      </div>
      <p>
        <strong>{n(u.inputTokens + u.outputTokens)}</strong> tokens in {plural(u.requests, 'request')}:{' '}
        {n(u.inputTokens)} sent and {n(u.outputTokens)} written.{' '}
        {limit !== null && (
          <>
            This month: {n(u.monthTokens)} of {n(limit)}.
          </>
        )}
      </p>
      {u.requests > 0 && (
        <>
          <div className="two">
            <Split title="By task" rows={u.byKind.map((k) => ({ ...k, name: AI_KINDS[k.kind] ?? k.kind }))} />
            <Split title="By person" rows={u.byPerson} />
          </div>
          <div className="col">
            <h3>Latest requests</h3>
            <div className="list">
              {u.recent.slice(0, all ? 50 : 10).map((r) => (
                <div key={r.id} className="row between">
                  <div className="grow">
                    <strong>{AI_KINDS[r.kind] ?? r.kind}</strong> {r.subject}{' '}
                    {r.status !== 'done' && (
                      <Tag tone={r.status === 'failed' ? 'bad' : undefined}>{state[r.status]}</Tag>
                    )}
                    <p className="mut small">
                      {r.by?.name ?? r.via ?? 'API'}, <Ago at={r.at} />, {r.model} on {r.service}
                    </p>
                    {r.error && <p className="small">{r.error}</p>}
                  </div>
                  <span className="num nowrap">{n(r.inputTokens + r.outputTokens)} tokens</span>
                </div>
              ))}
            </div>
            {!all && u.recent.length > 10 && (
              <div>
                <Button onClick={() => setAll(true)}>Show more</Button>
              </div>
            )}
          </div>
        </>
      )}
      <p className="mut small">
        Counts come from the service. A request that was stopped may have used tokens that are not counted here, so
        check the bill of your AI account too.
      </p>
    </section>
  );
}
const Split = ({ title, rows }: { title: string; rows: { name: string; requests: number; tokens: number }[] }) => (
  <div className="col" style={{ gap: 6 }}>
    <h3>{title}</h3>
    {rows.map((r) => (
      <div key={r.name} className="row between">
        <span className="grow">
          {r.name} <span className="mut small">{plural(r.requests, 'request')}</span>
        </span>
        <span className="num">{n(r.tokens)}</span>
      </div>
    ))}
  </div>
);
