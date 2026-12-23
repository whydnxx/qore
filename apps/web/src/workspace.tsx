import { useMemo } from 'react';
import { setWorkspace, useGet } from './api.ts';
import { WorkspaceContext, useWorkspace } from './context.tsx';
import { OverviewPage } from './pages/overview.tsx';
import { CasesPage } from './pages/cases/index.tsx';
import { CasePage } from './pages/case.tsx';
import { PlansPage } from './pages/plans.tsx';
import { RunsPage } from './pages/runs.tsx';
import { RunPage } from './pages/run.tsx';
import { DefectPage, DefectsPage } from './pages/defects.tsx';
import { SettingsPage } from './pages/settings/index.tsx';
import type { Me, Project } from '@qore/shared/types';
import { Empty, Loading, Problem, Redirect, useTitle } from './ui/index.tsx';
import { ProjectForm } from './pages/settings/projects.tsx';
import { extra } from './shell/nav.ts';
import { Shell } from './shell/shell.tsx';
function FirstProject() {
  useTitle('Create your first project');
  return (
    <div className="welcome">
      <h1>Create your first project</h1>
      <p className="mut">A project holds the tests for one product or service.</p>
      <ProjectForm />
    </div>
  );
}
function Home() {
  const { data } = useGet<Project[]>('/projects'),
    w = useWorkspace(),
    first = data?.find((p) => !p.archivedAt);
  if (!data) return <Loading />;
  if (first) return <Redirect to={`${w.base}/${first.key}/overview`} />;
  return w.can('projects:write') ? (
    <FirstProject />
  ) : (
    <Empty title="No projects yet">An admin needs to create the first project.</Empty>
  );
}
function ProjectRoutes({ path }: { path: string }) {
  const [page, id] = path.split('/'),
    n = Number(id);
  if (page === 'overview' || !page) return <OverviewPage />;
  if (page === 'cases')
    return id === 'new' ? <CasePage number={null} /> : id ? <CasePage number={n || -1} /> : <CasesPage />;
  if (page === 'plans') return <PlansPage />;
  if (page === 'runs') return id ? <RunPage key={n} number={n || -1} /> : <RunsPage />;
  if (page === 'defects') return id ? <DefectPage key={n} number={n || -1} /> : <DefectsPage />;
  const C = extra.find((p) => p.path === page)?.component;
  return C ? <C /> : <Problem error={{ status: 404, message: 'Check the address, or pick a page from the menu.' }} />;
}
/** Everything behind the sign-in. It loads on its own, so the sign-in page stays small. */
export function Workspace({ me, slug, rest }: { me: Me; slug: string; rest: string }) {
  const w = me.workspaces.find((x) => x.slug === slug);
  const [first, ...more] = rest.split('/'),
    settings = first === 'settings';
  // Requests made while rendering need the new workspace already in place.
  setWorkspace(slug);
  const value = useMemo(() => w && { user: me.user, slug, name: w.name, role: w.role, base: `/w/${slug}` }, [me, slug]);
  if (!value) return <Problem error={{ status: 404, message: 'You are not a member of that workspace.' }} />;
  return (
    <WorkspaceContext value={value}>
      <Shell me={me} projectKey={first && !settings ? first.toUpperCase() : undefined}>
        {settings ? (
          <SettingsPage section={more[0] ?? 'members'} />
        ) : first ? (
          <ProjectRoutes path={more.join('/')} />
        ) : (
          <Home />
        )}
      </Shell>
    </WorkspaceContext>
  );
}
