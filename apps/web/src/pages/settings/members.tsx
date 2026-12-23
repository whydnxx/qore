import { UserPlus } from 'lucide-react';
import { useState } from 'react';
import { refresh, send, useGet } from '../../api.ts';
import { useMembers, useWorkspace } from '../../context.tsx';
import { RoleSteps } from './roles.tsx';
import { ROLES, outranks } from '@qore/shared/permissions';
import type { Invite } from '@qore/shared/types';
import { Ago, Button, cap, Dialog, Field, Form, Input, plural, Select, Tag, useToast } from '../../ui/index.tsx';
import { CopyBox } from '../../ui/copy-box.tsx';

export function Members() {
  const { can, role } = useWorkspace(),
    { attempt } = useToast(),
    people = useMembers(),
    manage = can('members:write'),
    invites = useGet<Invite[]>(manage ? '/invites' : null).data ?? [];
  const [invite, setInvite] = useState(false),
    [made, setMade] = useState<{ email: string; url: string; mailed: boolean } | null>(null),
    roles = ROLES.filter((r) => outranks(role, r));
  const again = () => refresh('/members', '/invites');
  return (
    <>
      <section className="col">
        <div className="row between">
          <div>
            <h2>{plural(people.length, 'member')}</h2>
            <p className="mut">Each role can do what the ones below it can, plus one step.</p>
          </div>
          {manage && (
            <Button kind="primary" icon={UserPlus} onClick={() => setInvite(true)}>
              Invite someone
            </Button>
          )}
        </div>
        <RoleSteps />
      </section>
      {invites.length > 0 && (
        <section className="col">
          <h2>Waiting to join</h2>
          <div className="list">
            {invites.map((i) => (
              <div key={i.id} className="row between">
                <span>
                  {i.email} <Tag>{cap(i.role)}</Tag>{' '}
                  <span className="mut small">
                    {i.by && `from ${i.by.name}, `}expires <Ago at={i.expiresAt} />
                  </span>
                </span>
                {outranks(role, i.role) && (
                  <Button
                    onClick={async () => {
                      await attempt(send('DELETE', `/invites/${i.id}`));
                      again();
                    }}
                  >
                    Cancel invitation
                  </Button>
                )}
              </div>
            ))}
          </div>
        </section>
      )}
      {invite && (
        <Dialog
          title="Invite someone"
          onClose={() => {
            setInvite(false);
            setMade(null);
          }}
        >
          {made ? (
            <div className="col" style={{ gap: 16 }}>
              <p>
                {made.mailed
                  ? `QORE emailed this link to ${made.email}. You can also send it yourself.`
                  : `Send this link to ${made.email}.`}{' '}
                It works once, for 7 days, and is shown only now.
              </p>
              <CopyBox label="Invitation link" value={made.url} />
              <div className="actions">
                <Button onClick={() => setMade(null)}>Invite another</Button>
                <Button
                  kind="primary"
                  onClick={() => {
                    setInvite(false);
                    setMade(null);
                  }}
                >
                  Done
                </Button>
              </div>
            </div>
          ) : (
            <Form
              submit="Create invitation"
              onCancel={() => setInvite(false)}
              onSubmit={async (v) => {
                setMade(await send('POST', '/invites', v));
                again();
              }}
            >
              {(e) => (
                <>
                  <Field label="Email" error={e.email}>
                    <Input name="email" type="email" autoFocus />
                  </Field>
                  <Field label="Role">
                    <Select name="role" defaultValue="tester" options={roles} />
                  </Field>
                </>
              )}
            </Form>
          )}
        </Dialog>
      )}
    </>
  );
}
