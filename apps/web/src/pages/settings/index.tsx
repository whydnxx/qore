import { Link } from 'wouter';
import { useWorkspace } from '../../context.tsx';
import { features } from '../../registry.tsx';
import { Workflows } from './workflows.tsx';
import { type Permission } from '@qore/shared/permissions';
import { Empty, useTitle } from '../../ui/index.tsx';
import { Members } from './members.tsx';
import { Projects } from './projects.tsx';
import { Api } from './api.tsx';
import { General } from './general.tsx';
import { Account } from './account.tsx';

const tabs: { path: string; label: string; perm?: Permission; component: () => React.ReactNode }[] = [
  { path: 'members', label: 'Members and roles', component: Members },
  { path: 'projects', label: 'Projects', component: Projects },
  { path: 'workflows', label: 'Workflows', component: Workflows },
  { path: 'api', label: 'API and CI', perm: 'integrations:write', component: Api },
];
const last = [
  { path: 'general', label: 'General', component: General },
  { path: 'account', label: 'Your account', component: Account },
];
/** On a phone the row of tabs scrolls sideways, and the open one may start outside the screen. */
const showTab = (el: HTMLElement | null) => {
  const row = el?.parentElement;
  if (el && row) row.scrollLeft = el.offsetLeft - row.offsetLeft - (row.clientWidth - el.clientWidth) / 2;
};
export function SettingsPage({ section }: { section: string }) {
  const { base, can, name } = useWorkspace(),
    all = [...tabs, ...features.flatMap((f) => f.settings ?? []), ...last].filter(
      (t) => !('perm' in t) || !t.perm || can(t.perm),
    ),
    at = all.find((t) => t.path === section),
    C = at?.component;
  useTitle(at ? `${at.label}, settings` : 'Settings');
  return (
    <>
      <header className="page-head">
        <div>
          <h1>Settings</h1>
          <p>{name}</p>
        </div>
      </header>
      <nav className="tabs" aria-label="Settings">
        {all.map((t) => (
          <Link
            key={t.path}
            href={`${base}/settings/${t.path}`}
            className={t === at ? 'active' : ''}
            aria-current={t === at ? 'page' : undefined}
            ref={t === at ? showTab : undefined}
          >
            {t.label}
          </Link>
        ))}
      </nav>
      <div className="page" style={{ paddingTop: 24 }}>
        {C ? <C /> : <Empty title="That setting does not exist" />}
      </div>
    </>
  );
}
