import { ChevronsUpDown, LogOut, Menu, Search, Settings, X } from 'lucide-react';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Link, useLocation } from 'wouter';
import { queryClient, send, useGet, useLive } from '../api.ts';
import { ProjectContext, useWorkspace } from '../context.tsx';
import { Slot } from '../registry.tsx';
import type { Me, Project } from '@qore/shared/types';
import { Avatar, Catch, cx, IconButton, Loading, Mark, Problem } from '../ui/index.tsx';
import { Attribution } from '../ui/attribution.tsx';
import { core, extra } from './nav.ts';
import { Palette } from './palette.tsx';
import { Switcher } from './switcher.tsx';

export function Shell({ me, projectKey, children }: { me: Me; projectKey?: string; children: ReactNode }) {
  const w = useWorkspace(),
    [loc, go] = useLocation(),
    projects = useGet<Project[]>('/projects'),
    project = projects.data?.find((p) => p.key === projectKey),
    menu = project ?? projects.data?.find((p) => !p.archivedAt),
    base = menu && `${w.base}/${menu.key}`;
  const [open, setOpen] = useState(false),
    [palette, setPalette] = useState(false),
    [switching, setSwitching] = useState(false),
    connected = useLive(w.slug),
    [late, setLate] = useState(false),
    toggle = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    setOpen(false);
    document.querySelector('.main')?.scrollTo(0, 0);
  }, [loc]);
  useEffect(() => {
    if (!open) return;
    const wide = matchMedia('(min-width: 821px)'),
      close = () => setOpen(false);
    const onKey = (e: KeyboardEvent) => {
      // A dialog opened from the menu closes first.
      if (e.key !== 'Escape' || document.querySelector('dialog[open]')) return;
      close();
      toggle.current?.focus();
    };
    addEventListener('keydown', onKey);
    wide.addEventListener('change', close);
    return () => {
      removeEventListener('keydown', onKey);
      wide.removeEventListener('change', close);
    };
  }, [open]);
  useEffect(() => {
    if (connected) return setLate(false);
    const t = setTimeout(() => setLate(true), 4000);
    return () => clearTimeout(t);
  }, [connected]);
  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setPalette((p) => !p);
      }
    };
    addEventListener('keydown', h);
    return () => removeEventListener('keydown', h);
  }, []);
  const value = useMemo(
    () =>
      project && {
        project,
        key: project.key,
        base: `${w.base}/${project.key}`,
        api: `/projects/${project.key}`,
        archived: !!project.archivedAt,
      },
    [project, w.base],
  );
  let body = children;
  if (projects.error) body = <Problem error={projects.error} retry={projects.refetch} />;
  else if (!projects.data) body = <Loading />;
  else if (projectKey && !project)
    body = <Problem error={{ status: 404, message: `There is no project ${projectKey} in this workspace.` }} />;
  const link = (p: { path: string; label: string; icon: any }) => (
    <Link
      key={p.path}
      href={`${base}/${p.path}`}
      className={loc.startsWith(`${base}/${p.path}`) ? 'active' : ''}
      aria-current={loc.startsWith(`${base}/${p.path}`) ? 'page' : undefined}
    >
      <p.icon size={18} aria-hidden />
      {p.label}
    </Link>
  );
  return (
    <div className={cx('shell', open && 'open')}>
      <header className="topbar">
        <Mark size={26} />
        <strong>{project?.name ?? w.name}</strong>
        {menu && <IconButton icon={Search} label="Search" onClick={() => setPalette(true)} />}
        <Slot name="TopItem" props={{}} />
        <IconButton
          ref={toggle}
          icon={open ? X : Menu}
          label={open ? 'Close menu' : 'Open menu'}
          aria-expanded={open}
          onClick={() => setOpen(!open)}
        />
      </header>
      <aside className="side" aria-label="Workspace">
        <Link href={w.base} className="brand">
          <Mark />
          <span>
            QORE<small>by WYCA</small>
          </span>
        </Link>
        <button type="button" className="switcher" onClick={() => setSwitching(true)}>
          <span>
            {menu?.name ?? 'No project'}
            <small>{w.name}</small>
          </span>
          <ChevronsUpDown size={17} aria-hidden />
        </button>
        <nav aria-label="Main">
          {base && [...core, ...extra.filter((p) => !p.perm || w.can(p.perm))].map(link)}
          <Link href={`${w.base}/settings/members`} className={loc.startsWith(`${w.base}/settings`) ? 'active' : ''}>
            <Settings size={18} aria-hidden />
            Settings
          </Link>
        </nav>
        <div className="foot">
          {menu && (
            <button type="button" className="link" onClick={() => setPalette(true)}>
              <Search size={18} aria-hidden />
              Search<kbd className="kbd">{/Mac|iP/.test(navigator.platform) ? '⌘K' : 'Ctrl K'}</kbd>
            </button>
          )}
          <Slot name="SideItem" props={{}} />
          <div className="row" style={{ flexWrap: 'nowrap', padding: '0 0 0 8px' }}>
            <Avatar person={me.user} size={30} />
            <Link
              href={`${w.base}/settings/account`}
              className="grow"
              style={{ color: '#fff', textDecoration: 'none' }}
            >
              {me.user.name}
            </Link>
            <IconButton
              icon={LogOut}
              label="Sign out"
              onClick={async () => {
                await send('POST', '/auth/logout').catch(() => {});
                // Keep the /me entry itself: screens are watching it, and would miss a replacement.
                queryClient.setQueryData(['/me'], null);
                go('/login');
                queryClient.removeQueries({ predicate: (q) => q.queryKey[0] !== '/me' });
              }}
            />
          </div>
          <Attribution />
        </div>
      </aside>
      <main className="main" inert={open}>
        {late && (
          <div className="offline" role="status">
            Reconnecting. What you see may be out of date.
          </div>
        )}
        {project?.archivedAt && (
          <div className="offline">This project is archived, so it can be read but not changed.</div>
        )}
        <Catch at={loc}>{value ? <ProjectContext value={value}>{body}</ProjectContext> : body}</Catch>
      </main>
      {palette && menu && <Palette base={base!} project={menu} onClose={() => setPalette(false)} />}
      {switching && (
        <Switcher me={me} projects={projects.data ?? []} project={project} onClose={() => setSwitching(false)} />
      )}
    </div>
  );
}
