import { Pencil, Plus, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { refresh, send, useGet } from '../../api.ts';
import { ALERT_EVENTS, ALERT_KINDS, type Alert, type AlertEvent } from '@qore/shared/integrations';
import type { Connection, Project } from '@qore/shared/types';
import {
  Button,
  Confirm,
  Dialog,
  Field,
  Form,
  IconButton,
  Loading,
  Problem,
  Select,
  Tag,
  useToast,
} from '../../ui/index.tsx';

export const eventLabel = (key: string) => ALERT_EVENTS.find((e) => e.key === key)?.label ?? key;

const groups = [...new Set(ALERT_EVENTS.map((e) => e.group))];

function AlertForm({
  item,
  connections,
  projects,
  onClose,
}: {
  item?: Alert;
  connections: Connection[];
  projects: Project[];
  onClose(): void;
}) {
  const [events, setEvents] = useState<AlertEvent[]>(item?.events ?? ['run.finished', 'defect.created']),
    [onlyFailures, setOnly] = useState(item?.onlyFailures ?? false);
  return (
    <Dialog title={item ? 'Edit alert' : 'New alert'} onClose={onClose} wide>
      <Form
        submit={item ? 'Save alert' : 'Add alert'}
        onCancel={onClose}
        onSubmit={async (v) => {
          const b = { connectionId: v.connectionId, projectId: v.projectId || null, events, onlyFailures };
          await (item ? send('PATCH', `/alerts/${item.id}`, b) : send('POST', '/alerts', b));
          refresh('/alerts');
          onClose();
        }}
      >
        {(e) => (
          <>
            <div className="two">
              <Field label="Send to" error={e.connectionId}>
                <Select
                  name="connectionId"
                  defaultValue={item?.connectionId}
                  options={connections.map((c) => ({ value: c.id, label: c.name }))}
                />
              </Field>
              <Field label="From" error={e.projectId}>
                <Select
                  name="projectId"
                  defaultValue={item?.projectId ?? ''}
                  options={[
                    { value: '', label: 'Every project' },
                    ...projects.map((p) => ({ value: p.id, label: p.name })),
                  ]}
                />
              </Field>
            </div>
            <fieldset className="plain-set">
              <legend>When</legend>
              <div className="event-groups">
                {groups.map((g) => (
                  <fieldset key={g}>
                    <legend className="small">{g}</legend>
                    {ALERT_EVENTS.filter((x) => x.group === g).map((x) => (
                      <label key={x.key} className="check">
                        <input
                          type="checkbox"
                          checked={events.includes(x.key)}
                          onChange={(c) =>
                            setEvents((l) => (c.target.checked ? [...l, x.key] : l.filter((k) => k !== x.key)))
                          }
                        />
                        {x.label}
                      </label>
                    ))}
                  </fieldset>
                ))}
              </div>
              {e.events && (
                <p className="form-error" role="alert">
                  {e.events}
                </p>
              )}
            </fieldset>
            {events.includes('run.finished') && (
              <label className="check">
                <input type="checkbox" checked={onlyFailures} onChange={(c) => setOnly(c.target.checked)} />
                Leave out finished runs in which nothing failed
              </label>
            )}
          </>
        )}
      </Form>
    </Dialog>
  );
}

export function Alerts({ connections }: { connections: Connection[] }) {
  const q = useGet<Alert[]>('/alerts'),
    projects = useGet<Project[]>('/projects').data,
    { attempt } = useToast(),
    [form, setForm] = useState<{ item?: Alert } | null>(null),
    [remove, setRemove] = useState<Alert | null>(null);
  const places = connections.filter((c) => (ALERT_KINDS as readonly string[]).includes(c.kind));
  if (q.error) return <Problem error={q.error} retry={q.refetch} />;
  if (!q.data || !projects) return <Loading />;
  return (
    <section className="col">
      <div className="row between">
        <div>
          <h2>Alerts</h2>
          <p className="mut">Choose what goes to Slack or to your webhooks.</p>
        </div>
        {places.length > 0 && (
          <Button icon={Plus} onClick={() => setForm({})}>
            New alert
          </Button>
        )}
      </div>
      {q.data.length ? (
        <div className="list">
          {q.data.map((a) => (
            <div key={a.id} className="row between">
              <div className="grow">
                <strong>
                  {a.projectKey ?? 'Every project'} to {a.connectionName}
                </strong>{' '}
                {!a.enabled && <Tag>Off</Tag>}
                <p className="mut small">
                  {a.events
                    .map((k) => eventLabel(k) + (k === 'run.finished' && a.onlyFailures ? ' with failures' : ''))
                    .join(', ')}
                </p>
              </div>
              <div className="row" style={{ gap: 2 }}>
                <Button
                  aria-label={`Turn ${a.enabled ? 'off' : 'on'} the alert to ${a.connectionName}`}
                  onClick={async () => {
                    await attempt(send('PATCH', `/alerts/${a.id}`, { enabled: !a.enabled }));
                    refresh('/alerts');
                  }}
                >
                  Turn {a.enabled ? 'off' : 'on'}
                </Button>
                <IconButton
                  icon={Pencil}
                  label={`Edit the alert to ${a.connectionName}`}
                  onClick={() => setForm({ item: a })}
                />
                <IconButton
                  icon={Trash2}
                  label={`Delete the alert to ${a.connectionName}`}
                  onClick={() => setRemove(a)}
                />
              </div>
            </div>
          ))}
        </div>
      ) : (
        <p className="mut">
          {places.length ? 'No alerts yet, so nothing is sent.' : 'Connect Slack or a webhook first.'}
        </p>
      )}
      {form && <AlertForm {...form} connections={places} projects={projects} onClose={() => setForm(null)} />}
      {remove && (
        <Confirm
          title={`Delete the alert to ${remove.connectionName}?`}
          body="Messages that are already waiting are still sent."
          action="Delete alert"
          onClose={() => setRemove(null)}
          onConfirm={async () => {
            await send('DELETE', `/alerts/${remove.id}`);
            refresh('/alerts');
          }}
        />
      )}
    </section>
  );
}
