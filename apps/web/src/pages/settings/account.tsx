import { useState } from 'react';
import { queryClient, send, useMe } from '../../api.ts';
import { Field, Form, Input, Select, useToast } from '../../ui/index.tsx';

export function Account() {
  const me = useMe().data!,
    { notify } = useToast(),
    save = async (v: Record<string, string>, said: string) => {
      queryClient.setQueryData(['/me'], await send('PATCH', '/me', v));
      notify(said);
    },
    [n, setN] = useState(0);
  const [theme, setTheme] = useState(() => {
    try {
      return localStorage.getItem('qore-theme') ?? '';
    } catch {
      return '';
    }
  });
  return (
    <div className="narrow">
      <Form submit="Save name" onSubmit={(v) => save(v, 'Name saved')}>
        {(e) => (
          <>
            <Field label="Your name" error={e.name}>
              <Input name="name" defaultValue={me.user.name} autoComplete="name" />
            </Field>
            <Field label="Email">
              <Input value={me.user.email} disabled readOnly />
            </Field>
          </>
        )}
      </Form>
      <Field label="Appearance">
        <Select
          value={theme}
          onChange={(e) => {
            const t = e.target.value;
            setTheme(t);
            if (t) document.documentElement.dataset.theme = t;
            else delete document.documentElement.dataset.theme;
            try {
              localStorage.setItem('qore-theme', t);
            } catch {
              /* private window */
            }
          }}
          options={[
            { value: '', label: 'Match my device' },
            { value: 'light', label: 'Light' },
            { value: 'dark', label: 'Dark' },
          ]}
        />
      </Field>
      <section className="col">
        <h2>Change password</h2>
        <Form
          key={n}
          submit="Change password"
          onSubmit={async (v) => {
            await save(v, 'Password changed. Other devices are signed out.');
            setN(n + 1);
          }}
        >
          {(e) => (
            <>
              <Field label="Current password" error={e.currentPassword}>
                <Input name="currentPassword" type="password" autoComplete="current-password" />
              </Field>
              <Field label="New password" error={e.newPassword} hint="At least 10 characters">
                <Input name="newPassword" type="password" autoComplete="new-password" />
              </Field>
            </>
          )}
        </Form>
      </section>
    </div>
  );
}
