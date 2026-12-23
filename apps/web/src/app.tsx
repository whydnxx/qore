import { QueryClientProvider } from '@tanstack/react-query';
import { Suspense, lazy } from 'react';
import { Route, Switch } from 'wouter';
import { queryClient, send, useMe } from './api.ts';
import { AcceptInvite, Forgot, Login, Reset, Signup, ConfirmSignup } from './pages/auth.tsx';
import { AboutPage } from './pages/about.tsx';
import { Catch, Field, Form, Input, Loading, Problem, Redirect, Toasts, useTitle } from './ui/index.tsx';

const Workspace = lazy(() => import('./workspace.tsx').then((m) => ({ default: m.Workspace })));
const SharePage = lazy(() => import('./features/reports/run.tsx').then((m) => ({ default: m.SharePage })));

function NewWorkspace() {
  useTitle('Create a workspace');
  return (
    <div className="welcome">
      <h1>Create a workspace</h1>
      <p className="mut">You are not in any workspace right now.</p>
      <Form
        submit="Create workspace"
        onSubmit={async (v) => {
          await send('POST', '/workspaces', v);
          await queryClient.invalidateQueries({ queryKey: ['/me'] });
        }}
      >
        <Field label="Workspace name">
          <Input name="name" autoFocus />
        </Field>
      </Form>
    </div>
  );
}
let lastSlug = '';
function Root() {
  const q = useMe(),
    me = q.data;
  if (q.error) return <Problem error={q.error} retry={q.refetch} />;
  if (me === undefined) return <Loading />;
  return (
    <Catch at="" retry={() => location.reload()}>
      <Suspense fallback={<Loading />}>
        <Switch>
          <Route path="/invite/:token/:confirm?">{(p) => <AcceptInvite token={p.token!} confirm={p.confirm} />}</Route>
          <Route path="/share/:token">{(p) => <SharePage token={p.token} />}</Route>
          <Route path="/about">
            <AboutPage />
          </Route>
          <Route path="/login">{me ? <Redirect to="/" /> : <Login />}</Route>
          <Route path="/forgot">
            <Forgot />
          </Route>
          <Route path="/reset/:token">{(p) => <Reset token={p.token} />}</Route>
          <Route path="/signup/:token">{(p) => (me ? <Redirect to="/" /> : <ConfirmSignup token={p.token} />)}</Route>
          <Route path="/signup">{me ? <Redirect to="/" /> : <Signup />}</Route>
          <Route path="/w/:slug/*?">
            {(p) => {
              if (!me) return <Redirect to="/login" />;
              if (lastSlug && lastSlug !== p.slug)
                queryClient.removeQueries({ predicate: (x) => x.queryKey[0] !== '/me' });
              lastSlug = p.slug!;
              return <Workspace key={p.slug} me={me} slug={p.slug!} rest={(p as any)['*'] ?? ''} />;
            }}
          </Route>
          <Route>
            {!me ? (
              <Redirect to="/login" />
            ) : me.workspaces[0] ? (
              <Redirect to={`/w/${me.workspaces[0].slug}`} />
            ) : (
              <NewWorkspace />
            )}
          </Route>
        </Switch>
      </Suspense>
    </Catch>
  );
}
export const App = () => (
  <QueryClientProvider client={queryClient}>
    <Toasts>
      <Root />
    </Toasts>
  </QueryClientProvider>
);
