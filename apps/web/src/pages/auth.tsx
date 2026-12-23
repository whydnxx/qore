import { useState, type ReactNode } from 'react';
import { Link, useLocation } from 'wouter';
import { queryClient, send, useGet, useMe } from '../api.ts';
import type { Me } from '@qore/shared/types';
import { Button, Field, Form, Input, Loading, Mark, Strip, useTitle } from '../ui/index.tsx';
import { Attribution } from '../ui/attribution.tsx';

const signedIn = (me: Me) => {
  // The last session may have ended without the Sign out button, which leaves that person's data behind.
  queryClient.removeQueries({ predicate: (q) => q.queryKey[0] !== '/me' });
  queryClient.setQueryData(['/me'], me);
};
function Frame({ title, children }: { title: string; children: ReactNode }) {
  useTitle(title);
  return (
    <main className="auth">
      <section>
        <h1>{title}</h1>
        {children}
        <Attribution />
      </section>
      <aside>
        <div className="brand">
          <Mark size={44} />
          <span>
            QORE<small>by WYCA</small>
          </span>
        </div>
        <p>One bar for every test. The ones that fail drop below the line.</p>
        <Strip value="pppfppbpfppfp|pppppppspp|ppppbpppp|ppfpppuu|uuuuuuu" height={96} label="A test run in progress" />
      </aside>
    </main>
  );
}

export function Login() {
  const [, go] = useLocation();
  return (
    <Frame title="Sign in to QORE">
      <Form
        submit="Sign in"
        onSubmit={async (v) => {
          signedIn(await send('POST', '/auth/login', v));
          go('/');
        }}
      >
        {(e) => (
          <>
            <Field label="Email" error={e.email}>
              <Input name="email" type="email" autoComplete="username" autoFocus />
            </Field>
            <Field label="Password" error={e.password}>
              <Input name="password" type="password" autoComplete="current-password" />
            </Field>
          </>
        )}
      </Form>
      <div className="auth-links mut">
        <p>
          New here? <Link href="/signup">Create a workspace</Link>
        </p>
        <p>
          <Link href="/forgot">I forgot my password</Link>
        </p>
      </div>
    </Frame>
  );
}
export function Signup() {
  const [email, setEmail] = useState(''),
    [mailed, setMailed] = useState(false);
  if (email && !mailed) return <NewWorkspace email={email} />;
  return (
    <Frame title="Create your workspace">
      {mailed ? (
        <p role="status">We sent a message to {email}. Open the link in it to continue. It works for a day.</p>
      ) : (
        <Form
          submit="Continue"
          onSubmit={async (v) => {
            setMailed((await send<{ mail: boolean }>('POST', '/auth/signup/start', v)).mail);
            setEmail(v.email.trim());
          }}
        >
          {(e) => (
            <Field label="Email" error={e.email}>
              <Input name="email" type="email" autoComplete="username" autoFocus />
            </Field>
          )}
        </Form>
      )}
      <p className="mut">
        Already have an account? <Link href="/login">Sign in</Link>
      </p>
    </Frame>
  );
}
/** Opened from the message that shows the address belongs to this person. */
export function ConfirmSignup({ token }: { token: string }) {
  const { data, error } = useGet<{ email: string }>(`/auth/signup/${token}`);
  if (error)
    return (
      <Frame title="This link no longer works">
        <p>{(error as Error).message}</p>
        <Link className="btn" href="/signup">
          Ask for a new link
        </Link>
      </Frame>
    );
  return data ? <NewWorkspace email={data.email} confirm={token} /> : <Loading />;
}
function NewWorkspace({ email, confirm }: { email: string; confirm?: string }) {
  const [, go] = useLocation();
  return (
    <Frame title="Create your workspace">
      <Form
        submit="Create workspace"
        onSubmit={async (v) => {
          signedIn(await send('POST', '/auth/signup', { ...v, confirm }));
          go('/');
        }}
      >
        {(e) => (
          <>
            <Field label="Email" error={e.email}>
              <Input name="email" type="email" autoComplete="username" value={email} readOnly />
            </Field>
            <Field label="Workspace name" error={e.workspaceName} hint="Usually your team or company">
              <Input name="workspaceName" autoComplete="organization" autoFocus />
            </Field>
            <Field label="Your name" error={e.name}>
              <Input name="name" autoComplete="name" />
            </Field>
            <Field label="Password" error={e.password} hint="At least 10 characters">
              <Input name="password" type="password" autoComplete="new-password" />
            </Field>
          </>
        )}
      </Form>
      <p className="mut">
        Already have an account? <Link href="/login">Sign in</Link>
      </p>
    </Frame>
  );
}
/** `confirm` is there when the link came by mail, which shows that the address belongs to this person. */
export function AcceptInvite({ token, confirm }: { token: string; confirm?: string }) {
  const [, go] = useLocation(),
    me = useMe().data;
  const invite = useGet<{ email: string; role: string; workspace: string; hasAccount: boolean | null }>(
      `/invites/${token}${confirm ? `?confirm=${encodeURIComponent(confirm)}` : ''}`,
    ),
    i = invite.data;
  const [error, setError] = useState(''),
    [mailed, setMailed] = useState(false);
  if (invite.error)
    return (
      <Frame title="This invitation no longer works">
        <p>{(invite.error as Error).message}</p>
        <Link className="btn" href="/">
          Go to QORE
        </Link>
      </Frame>
    );
  if (!i) return <Loading />;
  const accept = async () => {
    try {
      signedIn(await send('POST', `/invites/${token}/accept`));
      go('/');
    } catch (e) {
      setError((e as Error).message);
    }
  };
  const askMail = async () => {
    try {
      await send('POST', `/invites/${token}/confirm`);
      setMailed(true);
    } catch (e) {
      setError((e as Error).message);
    }
  };
  return (
    <Frame title={`Join ${i.workspace}`}>
      {me ? (
        <>
          <p>You are signed in as {me.user.email}.</p>
          {error && (
            <p className="form-error" role="alert">
              {error}
            </p>
          )}
          <Button kind="primary" onClick={accept}>
            Join {i.workspace}
          </Button>
        </>
      ) : mailed ? (
        <p role="status">We sent a message to {i.email}. Open the link in it to continue. It works for a day.</p>
      ) : i.hasAccount !== false ? (
        <>
          <Form
            submit="Sign in and join"
            onSubmit={async (v) => {
              await send('POST', '/auth/login', { email: i.email, password: v.password });
              signedIn(await send('POST', `/invites/${token}/accept`));
              go('/');
            }}
          >
            <p>
              Sign in as {i.email} to join as {i.role}.
            </p>
            <Field label="Password">
              <Input name="password" type="password" autoComplete="current-password" autoFocus />
            </Field>
          </Form>
          {i.hasAccount === null && (
            <>
              <p className="mut">New to QORE? First confirm that this address is yours.</p>
              {error && (
                <p className="form-error" role="alert">
                  {error}
                </p>
              )}
              <Button onClick={askMail}>Send me a link</Button>
            </>
          )}
        </>
      ) : (
        <Form
          submit={`Join ${i.workspace}`}
          onSubmit={async (v) => {
            signedIn(await send('POST', '/auth/signup', { ...v, email: i.email, invite: token, confirm }));
            go('/');
          }}
        >
          {(e) => (
            <>
              <p>
                This invitation is for {i.email}. You will join as {i.role}.
              </p>
              <Field label="Your name" error={e.name}>
                <Input name="name" autoComplete="name" autoFocus />
              </Field>
              <Field label="Password" error={e.password} hint="At least 10 characters">
                <Input name="password" type="password" autoComplete="new-password" />
              </Field>
            </>
          )}
        </Form>
      )}
    </Frame>
  );
}

export function Forgot() {
  const [sent, setSent] = useState<boolean | null>(null);
  return (
    <Frame title="Choose a new password">
      {sent === null ? (
        <Form
          submit="Send me a link"
          onSubmit={async (v) => setSent((await send<{ mail: boolean }>('POST', '/auth/forgot', v)).mail)}
        >
          {(e) => (
            <Field label="Email" error={e.email} hint="The one you sign in with">
              <Input name="email" type="email" autoComplete="username" autoFocus />
            </Field>
          )}
        </Form>
      ) : sent ? (
        <p>If that address has an account, a link is on its way. It works for an hour.</p>
      ) : (
        <p>This server does not send email. Ask the person who runs it for a link to choose a new password.</p>
      )}
      <p className="mut">
        <Link href="/login">Back to sign in</Link>
      </p>
    </Frame>
  );
}
export function Reset({ token }: { token: string }) {
  const [, go] = useLocation();
  return (
    <Frame title="Choose a new password">
      <Form
        submit="Save password and sign in"
        onSubmit={async (v) => {
          signedIn(await send('POST', '/auth/reset', { token, password: v.password }));
          go('/');
        }}
      >
        {(e) => (
          <Field label="New password" error={e.password} hint="At least 10 characters">
            <Input name="password" type="password" autoComplete="new-password" autoFocus />
          </Field>
        )}
      </Form>
      <p className="mut">Other devices are signed out when you save.</p>
    </Frame>
  );
}
