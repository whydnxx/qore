import { Pencil, Plus, Trash2 } from 'lucide-react';
import { useEffect, useState } from 'react';
import { refresh, send, useGet } from '../../api.ts';
import { useWorkflows } from '../../context.tsx';
import { isTracker, type IssueDestination } from '@qore/shared/integrations';
import type { Connection, Project } from '@qore/shared/types';
import { labelOf } from '@qore/shared/workflows';
import {
  Button,
  Confirm,
  Dialog,
  Field,
  Form,
  IconButton,
  Input,
  Loading,
  Problem,
  Select,
  Tag,
} from '../../ui/index.tsx';

const TARGET: Record<string, { label: string; hint: string }> = {
  github: { label: 'Repository', hint: 'Such as acme/shop' },
  gitlab: { label: 'Project', hint: 'Its path, such as acme/web/shop' },
  jira: { label: 'Jira project', hint: 'Its key, such as SHOP' },
};

function useSettled<T>(value: T, ms = 350) {
  const [v, set] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => set(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return v;
}

function DestinationForm({
  item,
  connections,
  projects,
  onClose,
}: {
  item?: IssueDestination;
  connections: Connection[];
  projects: Project[];
  onClose(): void;
}) {
  const w = useWorkflows()?.defect,
    [connectionId, setConnection] = useState(item?.connectionId ?? connections[0].id),
    [target, setTarget] = useState(item?.target ?? ''),
    kind = connections.find((c) => c.id === connectionId)!.kind,
    jira = kind === 'jira',
    typed = useSettled(target.trim());
  const found = useGet<{ value: string; label: string }[]>(
      `/connections/${connectionId}/issue-targets?search=${encodeURIComponent(typed)}`,
      { placeholderData: (old) => old, retry: false },
    ),
    types = useGet<string[]>(
      jira && typed ? `/connections/${connectionId}/issue-types?target=${encodeURIComponent(typed)}` : null,
      { retry: false },
    ).data;
  const statuses = [
    { value: '', label: 'Leave it as it is' },
    ...(w?.statuses.map((s) => ({ value: s.key, label: `Move to ${s.label}` })) ?? []),
  ];
  return (
    <Dialog title={item ? 'Edit issue destination' : 'New issue destination'} onClose={onClose}>
      <Form
        submit={item ? 'Save destination' : 'Add destination'}
        onCancel={onClose}
        onSubmit={async (v) => {
          const b = {
            target,
            issueType: v.issueType ?? '',
            labels: v.labels
              .split(',')
              .map((s) => s.trim())
              .filter(Boolean),
            onDone: v.onDone || null,
            onReopen: v.onReopen || null,
          };
          await (item
            ? send('PATCH', `/issue-destinations/${item.id}`, b)
            : send('POST', '/issue-destinations', { ...b, connectionId, projectId: v.projectId }));
          refresh('/issue-destinations', '/projects');
          onClose();
        }}
      >
        {(e) => (
          <>
            {item ? (
              <p className="mut">
                {item.projectKey} defects go to {item.connectionName}.
              </p>
            ) : (
              <div className="two">
                <Field label="Defects from" error={e.projectId}>
                  <Select name="projectId" options={projects.map((p) => ({ value: p.id, label: p.name }))} />
                </Field>
                <Field label="Go to" error={e.connectionId}>
                  <Select
                    value={connectionId}
                    onChange={(x) => {
                      setConnection(x.target.value);
                      setTarget('');
                    }}
                    options={connections.map((c) => ({ value: c.id, label: c.name }))}
                  />
                </Field>
              </div>
            )}
            <Field
              label={TARGET[kind].label}
              error={e.target}
              hint={found.error ? `${(found.error as Error).message} You can still type it.` : TARGET[kind].hint}
            >
              <Input
                name="target"
                list="issue-targets"
                value={target}
                onChange={(x) => setTarget(x.target.value)}
                autoCapitalize="off"
                spellCheck={false}
              />
            </Field>
            <datalist id="issue-targets">
              {found.data?.map((t) => (
                <option key={t.value} value={t.value}>
                  {t.label}
                </option>
              ))}
            </datalist>
            {jira && (
              <Field label="Issue type" error={e.issueType}>
                {types?.length ? (
                  <Select
                    key={types.join()}
                    name="issueType"
                    defaultValue={[item?.issueType, 'Bug', types[0]].find((t) => t && types.includes(t))}
                    options={types.map((t) => ({ value: t, label: t }))}
                  />
                ) : (
                  <Input name="issueType" defaultValue={item?.issueType || 'Bug'} />
                )}
              </Field>
            )}
            <Field
              label="Labels"
              error={Object.entries(e).find(([k]) => k.startsWith('labels'))?.[1]}
              hint="Optional. Put a comma between them."
            >
              <Input name="labels" defaultValue={item?.labels.join(', ')} placeholder="bug, qa" />
            </Field>
            <div className="two">
              <Field label="When the issue is closed" error={e.onDone}>
                <Select key={`d${!!w}`} name="onDone" defaultValue={item?.onDone ?? ''} options={statuses} />
              </Field>
              <Field label="When it is reopened" error={e.onReopen}>
                <Select key={`r${!!w}`} name="onReopen" defaultValue={item?.onReopen ?? ''} options={statuses} />
              </Field>
            </div>
            <p className="mut small">QORE checks open issues about every 15 minutes, and closed ones every 6 hours.</p>
          </>
        )}
      </Form>
    </Dialog>
  );
}

export function Destinations({ connections }: { connections: Connection[] }) {
  const q = useGet<IssueDestination[]>('/issue-destinations'),
    all = useGet<Project[]>('/projects').data,
    w = useWorkflows()?.defect,
    [form, setForm] = useState<{ item?: IssueDestination } | null>(null),
    [remove, setRemove] = useState<IssueDestination | null>(null);
  const trackers = connections.filter((c) => isTracker(c.kind)),
    projects = all?.filter((p) => !p.archivedAt);
  if (q.error) return <Problem error={q.error} retry={q.refetch} />;
  if (!q.data || !projects) return <Loading />;
  const list = q.data,
    ready = trackers.length > 0 && projects.length > 0;
  return (
    <section className="col">
      <div className="row between">
        <div>
          <h2>Where defects go</h2>
          <p className="mut">
            Choose a repository or Jira project for each QORE project, to create issues from defects.
          </p>
        </div>
        {ready && (
          <Button icon={Plus} onClick={() => setForm({})}>
            New destination
          </Button>
        )}
      </div>
      {list.length ? (
        <div className="list">
          {list.map((d) => (
            <div key={d.id} className="row between">
              <div className="grow">
                <strong>
                  {d.projectKey} to {d.target}
                </strong>{' '}
                {d.labels.map((l) => (
                  <Tag key={l}>{l}</Tag>
                ))}
                <p className="mut small">
                  {[
                    d.connectionName,
                    d.issueType,
                    d.onDone && `closed moves to ${labelOf(w, d.onDone)}`,
                    d.onReopen && `reopened moves to ${labelOf(w, d.onReopen)}`,
                  ]
                    .filter(Boolean)
                    .join(', ')}
                </p>
              </div>
              <div className="row" style={{ gap: 2 }}>
                <IconButton icon={Pencil} label={`Edit ${d.target}`} onClick={() => setForm({ item: d })} />
                <IconButton icon={Trash2} label={`Remove ${d.target}`} onClick={() => setRemove(d)} />
              </div>
            </div>
          ))}
        </div>
      ) : (
        <p className="mut">
          {!trackers.length
            ? 'Connect GitHub, GitLab or Jira first.'
            : !projects.length
              ? 'Create a project first.'
              : 'No destinations yet.'}
        </p>
      )}
      {form && <DestinationForm {...form} connections={trackers} projects={projects} onClose={() => setForm(null)} />}
      {remove && (
        <Confirm
          title={`Stop sending ${remove.projectKey} defects to ${remove.target}?`}
          body="Issues that were already made stay linked, and their status keeps updating."
          action="Remove destination"
          onClose={() => setRemove(null)}
          onConfirm={async () => {
            await send('DELETE', `/issue-destinations/${remove.id}`);
            refresh('/issue-destinations', '/projects');
          }}
        />
      )}
    </section>
  );
}
