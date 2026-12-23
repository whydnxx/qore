import { Fragment, useState } from 'react';
import { Trash2 } from 'lucide-react';
import { refresh, send, useGet } from '../../api.ts';
import { useMembers, useWorkspace } from '../../context.tsx';
import { PERMISSIONS, ROLES, outranks, type Role } from '@qore/shared/permissions';
import type { ApiToken, Member } from '@qore/shared/types';
import { Button, cap, Confirm, cx, Select, useToast } from '../../ui/index.tsx';

/** What a role adds to the one below it, short enough to fit on its step. */
const STEP: Record<Role, string> = {
  owner: 'Delete the workspace',
  admin: 'Manage projects, tools and people',
  lead: 'Manage cases, plans and runs',
  tester: 'Record results, log defects',
  viewer: 'See everything',
};
const SHOWN = 8;
const a = (r: Role) => `${/^[aeiou]/.test(r) ? 'an' : 'a'} ${r}`;
/** What `more` may do and `less` may not, in the words of the permission list. */
const between = (more: Role, less: Role) =>
  Object.values(PERMISSIONS)
    .filter((p) => (p.roles as readonly Role[]).includes(more) && !(p.roles as readonly Role[]).includes(less))
    .map((p) => p.label.charAt(0).toLowerCase() + p.label.slice(1))
    .join('; ');

/** Every role with the people who have it, drawn as steps, because each role can do all that the ones below it can. */
export function RoleSteps() {
  const { can, user } = useWorkspace(),
    people = useMembers(),
    [chosen, choose] = useState<string | null>(null),
    [all, setAll] = useState<Role | null>(null),
    manage = can('members:write'),
    person = people.find((p) => p.id === chosen);
  return (
    <>
      <div className="ladder">
        {ROLES.map((r, i) => {
          const mine = people.filter((p) => p.role === r),
            shown = all === r ? mine : mine.slice(0, SHOWN);
          return (
            <Fragment key={r}>
              <strong>{cap(r)}</strong>
              <div className="who">
                {shown.map((p) => (
                  <button key={p.id} type="button" aria-pressed={p.id === chosen} onClick={() => choose(p.id)}>
                    {p.name}
                    {p.id === user.id && <span className="mut"> (you)</span>}
                  </button>
                ))}
                {mine.length > shown.length && (
                  <button type="button" className="mut" onClick={() => setAll(r)}>
                    and {mine.length - shown.length} more
                  </button>
                )}
                {!mine.length && <span className="mut">Nobody yet</span>}
              </div>
              <div className="reach">
                {[...ROLES].reverse().map((step, n) => (
                  <span
                    key={step}
                    className={cx(step === r && 'top', n < ROLES.length - 1 - i && 'has')}
                    aria-hidden={step !== r}
                  >
                    {step === r && STEP[r]}
                  </span>
                ))}
                <small aria-hidden>{STEP[r]}</small>
              </div>
            </Fragment>
          );
        })}
      </div>
      {person ? (
        <Chosen key={`${person.id} ${person.role}`} person={person} manage={manage} />
      ) : (
        <p className="mut">Choose a person to see their email{manage && ' or change their role'}.</p>
      )}
    </>
  );
}

const names = (l: ApiToken[]) => `the API token${l.length > 1 ? 's' : ''} ${l.map((t) => t.name).join(', ')}`;

function Chosen({ person, manage }: { person: Member; manage: boolean }) {
  const { can, role, user } = useWorkspace(),
    { attempt, notify } = useToast(),
    people = useMembers(),
    [want, setWant] = useState(person.role),
    [remove, setRemove] = useState(false),
    first = person.name.split(' ')[0],
    tokens = useGet<ApiToken[]>(manage && can('integrations:write') ? '/tokens' : null).data?.filter(
      (t) => t.by?.id === person.id,
    ),
    lost = tokens?.filter((t) => !outranks(want, t.role)) ?? [],
    onlyOwner = person.role === 'owner' && people.filter((p) => p.role === 'owner').length === 1,
    mayChange = manage && outranks(role, person.role) && !onlyOwner;
  const effect = onlyOwner
    ? `${first} is the only owner. Make someone else an owner before changing this.`
    : want === person.role
      ? mayChange && `Pick another role to see what would change for ${first}.`
      : outranks(want, person.role)
        ? `${first} could also: ${between(want, person.role)}.`
        : `${first} could no longer: ${between(person.role, want)}.${lost.length ? ` This also revokes ${names(lost)}.` : ''}`;
  return (
    <div className="chosen" aria-live="polite">
      <div>
        <strong>{person.name}</strong>
        <a href={`mailto:${person.email}`}>{person.email}</a>
      </div>
      {mayChange && (
        <span style={{ width: 120 }}>
          <Select
            aria-label={`Role for ${person.name}`}
            value={want}
            onChange={(e) => setWant(e.target.value as Role)}
            options={ROLES.filter((r) => outranks(role, r))}
          />
        </span>
      )}
      {effect && manage && <p>{effect}</p>}
      {mayChange && want !== person.role && (
        <Button
          kind="primary"
          onClick={async () => {
            if (await attempt(send('PATCH', `/members/${person.id}`, { role: want }).then(() => true))) {
              notify(`${person.name} is now ${a(want)}`);
              refresh('/members', '/me', '/invites', '/tokens');
            }
          }}
        >
          Make {first} {a(want)}
        </Button>
      )}
      {mayChange && want === person.role && person.id !== user.id && (
        <Button icon={Trash2} onClick={() => setRemove(true)}>
          Remove {first}
        </Button>
      )}
      {remove && (
        <Confirm
          title={`Remove ${person.name}?`}
          body={`They lose access right away, and invitations they sent stop working. ${tokens?.length ? `This also revokes ${names(tokens)}, so anything that uses ${tokens.length > 1 ? 'them' : 'it'} stops working. ` : ''}Their results and comments stay.`}
          action={`Remove ${person.name}`}
          onClose={() => setRemove(false)}
          onConfirm={async () => {
            await send('DELETE', `/members/${person.id}`);
            refresh('/members', '/invites', '/tokens');
          }}
        />
      )}
    </div>
  );
}
