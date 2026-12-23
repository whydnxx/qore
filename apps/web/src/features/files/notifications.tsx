import { Bell, Mail, MailOpen, Settings } from 'lucide-react';
import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { Link } from 'wouter';
import { queryClient, refresh, send, useGet } from '../../api.ts';
import { useWorkspace } from '../../context.tsx';
import {
  NOTIFICATION_KINDS,
  notificationPath,
  notificationText,
  type Notification,
  type NotificationKind,
  type NotificationSettings,
} from '@qore/shared/files';
import { Ago, Avatar, Button, Dialog, IconButton, Loading, Problem, Select, useToast } from '../../ui/index.tsx';

const PAGE = 30;
const useUnread = () => useGet<{ unread: number }>('/notifications/count').data?.unread ?? 0;
const short = (n: number) => (n > 99 ? '99+' : String(n));

function Inbox({ onClose }: { onClose(): void }) {
  const { base } = useWorkspace(),
    { attempt } = useToast(),
    [show, setShow] = useState('all'),
    [limit, setLimit] = useState(PAGE),
    unread = useUnread(),
    q = useGet<Notification[]>(`/notifications?limit=${limit}${show === 'unread' ? '&unread=true' : ''}`, {
      placeholderData: (p: any) => p,
    }),
    list = q.data;
  const mark = async (read: boolean, ids?: number[]) => {
    await attempt(send('POST', '/notifications/read', { ids, read }));
    refresh('/notifications');
  };
  return (
    <Dialog title="Notifications" onClose={onClose}>
      <div className="col">
        <div className="row between">
          <Select
            aria-label="Show"
            value={show}
            onChange={(e) => {
              setShow(e.target.value);
              setLimit(PAGE);
            }}
            options={[
              { value: 'all', label: 'All' },
              { value: 'unread', label: 'Unread' },
            ]}
          />
          <div className="row" style={{ gap: 4 }}>
            {unread > 0 && <Button onClick={() => mark(true)}>Mark all as read</Button>}
            <Link
              className="icon-btn"
              href={`${base}/settings/notifications`}
              aria-label="Notification settings"
              title="Notification settings"
              onClick={onClose}
            >
              <Settings size={18} aria-hidden />
            </Link>
          </div>
        </div>
        {q.error ? (
          <Problem error={q.error} retry={q.refetch} />
        ) : !list ? (
          <Loading />
        ) : !list.length ? (
          <div className="empty" style={{ padding: '40px 12px' }}>
            <h2>{show === 'unread' ? 'You have read everything' : 'Nothing yet'}</h2>
            <p>You hear about it here when someone mentions you, gives you work, or finishes a run of yours.</p>
          </div>
        ) : (
          <ul className="inbox">
            {list.map((n) => (
              <li key={n.id} className={n.read ? '' : 'unread'}>
                <Link
                  href={base + notificationPath(n)}
                  onClick={() => {
                    if (!n.read) mark(true, [n.id]);
                    onClose();
                  }}
                >
                  <Avatar person={{ id: n.actorId ?? 'api', name: n.actor }} size={30} />
                  <span className="said">
                    <span>
                      {!n.read && <span className="sr">Unread. </span>}
                      <strong>{n.actor}</strong> {notificationText(n)}
                    </span>
                    <span className="subject">{n.title}</span>
                    {n.excerpt && <span className="excerpt">{n.excerpt}</span>}
                    <span className="mut small">
                      <Ago at={n.at} />
                    </span>
                  </span>
                </Link>
                <IconButton
                  icon={n.read ? MailOpen : Mail}
                  label={n.read ? 'Mark as unread' : 'Mark as read'}
                  onClick={() => mark(!n.read, [n.id])}
                />
              </li>
            ))}
          </ul>
        )}
        {list && list.length >= limit && limit < 100 && (
          <Button onClick={() => setLimit(Math.min(100, limit + PAGE))}>Show older</Button>
        )}
      </div>
    </Dialog>
  );
}
/** Out of the menu, which is dark, and hidden on a phone. */
const Overlay = ({ onClose }: { onClose(): void }) => createPortal(<Inbox onClose={onClose} />, document.body);

export function BellLink() {
  const unread = useUnread(),
    [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" className="link" onClick={() => setOpen(true)}>
        <Bell size={18} aria-hidden />
        Notifications
        {unread > 0 && (
          <span className="badge">
            {short(unread)}
            <span className="sr"> unread</span>
          </span>
        )}
      </button>
      {open && <Overlay onClose={() => setOpen(false)} />}
    </>
  );
}
export function BellButton() {
  const unread = useUnread(),
    [open, setOpen] = useState(false),
    label = unread ? `Notifications, ${unread} unread` : 'Notifications';
  return (
    <>
      <button type="button" className="icon-btn bell" aria-label={label} title={label} onClick={() => setOpen(true)}>
        <Bell size={18} aria-hidden />
        {unread > 0 && (
          <span className="badge" aria-hidden>
            {short(unread)}
          </span>
        )}
      </button>
      {open && <Overlay onClose={() => setOpen(false)} />}
    </>
  );
}

const PATH = '/notification-settings';
export function NotificationChoices() {
  const { can, user } = useWorkspace(),
    { attempt, notify } = useToast(),
    q = useGet<NotificationSettings>(PATH),
    [busy, setBusy] = useState(false),
    s = q.data;
  // Answers can overtake each other when someone ticks fast, so the last one is asked for again.
  const [saving, setSaving] = useState(0);
  useEffect(() => {
    if (!saving) refresh(PATH);
  }, [saving]);
  if (q.error) return <Problem error={q.error} retry={q.refetch} />;
  if (!s) return <Loading />;
  const set = async (kind: NotificationKind, how: 'app' | 'email', on: boolean) => {
    const now = queryClient.getQueryData<NotificationSettings>([PATH])!,
      choices = { ...now.choices, [kind]: { ...now.choices[kind], [how]: on } };
    await queryClient.cancelQueries({ queryKey: [PATH] });
    queryClient.setQueryData([PATH], { ...now, choices });
    setSaving((n) => n + 1);
    if (await attempt(send('PUT', PATH, { choices }))) notify('Saved');
    setSaving((n) => n - 1);
  };
  return (
    <section className="col choices" style={{ gap: 16 }}>
      <div className="col" style={{ gap: 4 }}>
        <h2>What you hear about</h2>
        <p className="mut">
          These are your own choices for this workspace. {s.email && `Email goes to ${user.email}.`} You never hear
          about what you did yourself.
        </p>
      </div>
      {!s.email && (
        <p className="notice">
          This server does not send email yet. The person who runs it can turn it on with SMTP_URL.
        </p>
      )}
      <table>
        <thead>
          <tr>
            <th>When</th>
            <th>In QORE</th>
            <th>Email</th>
          </tr>
        </thead>
        <tbody>
          {NOTIFICATION_KINDS.map((k) => (
            <tr key={k.kind}>
              <th scope="row">
                {k.label}
                <br />
                <span className="mut small">{k.about}</span>
              </th>
              {(['app', 'email'] as const).map((how) => (
                <td key={how}>
                  <label>
                    <input
                      type="checkbox"
                      aria-label={`${k.label}, ${how === 'app' ? 'in QORE' : 'by email'}`}
                      checked={s.choices[k.kind][how] && (how === 'app' || s.email)}
                      disabled={how === 'email' && !s.email}
                      onChange={(e) => set(k.kind, how, e.target.checked)}
                    />
                  </label>
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
      {s.email && can('members:write') && (
        <div>
          <Button
            busy={busy}
            onClick={async () => {
              setBusy(true);
              const r = await attempt(send<{ to: string }>('POST', `${PATH}/test-email`));
              setBusy(false);
              if (r) notify(`Sent to ${r.to}`);
            }}
          >
            Send me a test email
          </Button>
        </div>
      )}
    </section>
  );
}
