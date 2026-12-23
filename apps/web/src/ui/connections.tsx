import { Pencil, Plus, Trash2 } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { refresh, send, useGet } from '../api.ts';
import { useWorkspace } from '../context.tsx';
import type { Connection, ConnectionGroup, ConnectionKind } from '@qore/shared/types';
import { Ago, Button, IconButton, Tag } from './basics.tsx';
import { Confirm, Dialog } from './dialog.tsx';
import { Empty, Loading } from './page.tsx';
import { Field, Form, Input, Select } from './form.tsx';
import { useToast } from './toast.tsx';

function ConnectionForm({ item, kinds, onClose }: { item?: Connection; kinds: ConnectionKind[]; onClose(): void }) {
  const { notify } = useToast(),
    [kind, setKind] = useState(item?.kind ?? kinds[0].kind),
    k = kinds.find((x) => x.kind === kind)!;
  return (
    <Dialog title={item ? `Edit ${item.name}` : 'New connection'} onClose={onClose}>
      <Form
        submit={item ? 'Save and check' : 'Connect'}
        onCancel={onClose}
        onSubmit={async ({ connectionName, ...values }) => {
          const c = await send<Connection>(
            item ? 'PATCH' : 'POST',
            item ? `/connections/${item.id}` : '/connections',
            item ? { name: connectionName, values } : { kind, name: connectionName, values },
          );
          const r = await send<{ ok: boolean; error: string | null }>('POST', `/connections/${c.id}/test`);
          notify(r.ok ? `${c.name} is connected` : `Saved, but it does not work yet. ${r.error}`);
          refresh('/connections');
          onClose();
        }}
      >
        {(e) => (
          <>
            {!item && kinds.length > 1 && (
              <Field label="Service">
                <Select
                  value={kind}
                  onChange={(x) => setKind(x.target.value)}
                  options={kinds.map((x) => ({ value: x.kind, label: x.label }))}
                />
              </Field>
            )}
            <p className="mut">{k.about}</p>
            {k.fields.map((f) => {
              const kept = f.type === 'secret' && item?.secrets.includes(f.name),
                value = item ? (item.config[f.name] ?? '') : (f.value ?? '');
              const hint = kept
                ? 'Saved. Leave it empty to keep it.'
                : (f.hint ?? (f.optional ? 'Optional' : undefined));
              return (
                <Field key={`${kind}.${f.name}`} label={f.label} hint={hint} error={e[f.name]}>
                  {f.type === 'select' ? (
                    <Select name={f.name} defaultValue={value} options={f.options!} />
                  ) : (
                    <Input
                      name={f.name}
                      type={f.type === 'secret' ? 'password' : f.type}
                      autoComplete={f.type === 'secret' ? 'new-password' : 'off'}
                      defaultValue={value}
                      placeholder={f.placeholder}
                    />
                  )}
                </Field>
              );
            })}
            <Field label="Name in QORE" error={e.name}>
              <Input name="connectionName" key={kind} defaultValue={item?.name ?? k.label} />
            </Field>
          </>
        )}
      </Form>
    </Dialog>
  );
}
/** The list of a workspace's connections in one group, with everything needed to add, check, edit and remove them. */
export function Connections({
  group,
  title,
  about,
  extra,
}: {
  group: ConnectionGroup;
  title: string;
  about: string;
  /** Extra controls on a row, such as "Make default". */
  extra?(c: Connection): ReactNode;
}) {
  const { can } = useWorkspace(),
    { attempt, notify } = useToast(),
    edit = can('integrations:write');
  const kinds = useGet<ConnectionKind[]>(`/connection-kinds?group=${group}`).data,
    list = useGet<Connection[]>(`/connections?group=${group}`).data;
  const [form, setForm] = useState<{ item?: Connection } | null>(null),
    [remove, setRemove] = useState<Connection | null>(null),
    [checking, setChecking] = useState('');
  if (!kinds || !list) return <Loading />;
  const add = edit && kinds.length > 0 && (
    <Button kind="primary" icon={Plus} onClick={() => setForm({})}>
      New connection
    </Button>
  );
  const test = async (c: Connection) => {
    setChecking(c.id);
    const r = await attempt(send<{ ok: boolean; error: string | null }>('POST', `/connections/${c.id}/test`));
    if (r) notify(r.ok ? `${c.name} works` : r.error!);
    setChecking('');
    refresh('/connections');
  };
  return (
    <section className="col">
      <div className="row between">
        <div>
          <h2>{title}</h2>
          <p className="mut">{about}</p>
        </div>
        {list.length > 0 && add}
      </div>
      {list.length ? (
        <div className="list">
          {list.map((c) => {
            const k = kinds.find((x) => x.kind === c.kind);
            return (
              <div key={c.id} className="row between">
                <div className="grow">
                  <strong>{c.name}</strong>{' '}
                  {c.lastError ? (
                    <Tag tone="bad">Needs attention</Tag>
                  ) : c.checkedAt ? (
                    <Tag tone="good">Working</Tag>
                  ) : (
                    <Tag>Not checked</Tag>
                  )}
                  <p className="mut small">
                    {[c.name !== k?.label && k?.label, c.config.url, c.config.model].filter(Boolean).join(', ')}
                    {c.checkedAt && (
                      <>
                        {' '}
                        checked <Ago at={c.checkedAt} />
                      </>
                    )}
                  </p>
                  {c.lastError && <p className="small">{c.lastError}</p>}
                </div>
                {edit && (
                  <div className="row" style={{ gap: 2 }}>
                    {extra?.(c)}
                    <Button busy={checking === c.id} onClick={() => test(c)}>
                      Check
                    </Button>
                    <IconButton icon={Pencil} label={`Edit ${c.name}`} onClick={() => setForm({ item: c })} />
                    <IconButton icon={Trash2} label={`Disconnect ${c.name}`} onClick={() => setRemove(c)} />
                  </div>
                )}
              </div>
            );
          })}
        </div>
      ) : (
        <Empty title="Nothing connected yet" action={add}>
          {edit ? `Connect ${kinds.map((k) => k.label).join(', ')}.` : 'An admin can connect a service here.'}
        </Empty>
      )}
      {form && <ConnectionForm {...form} kinds={kinds} onClose={() => setForm(null)} />}
      {remove && (
        <Confirm
          title={`Disconnect ${remove.name}?`}
          body="QORE deletes the saved credentials. Links it already made are kept."
          action="Disconnect"
          onClose={() => setRemove(null)}
          onConfirm={async () => {
            await send('DELETE', `/connections/${remove.id}`);
            refresh('/connections');
          }}
        />
      )}
    </section>
  );
}
