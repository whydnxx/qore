import { Plus } from 'lucide-react';
import { useState } from 'react';
import { refresh, send, useGet } from '../../api.ts';
import { useWorkspace } from '../../context.tsx';
import type { ApiToken, Project } from '@qore/shared/types';
import { Ago, Button, cap, Confirm, Dialog, Field, Form, Input, Select, Tag } from '../../ui/index.tsx';
import { CopyBox } from '../../ui/copy-box.tsx';

export function Api() {
  const { can } = useWorkspace(),
    tokens = useGet<ApiToken[]>('/tokens').data ?? [],
    projects = useGet<Project[]>('/projects').data ?? [],
    [form, setForm] = useState(false),
    [made, setMade] = useState<string | null>(null),
    [remove, setRemove] = useState<ApiToken | null>(null),
    origin = location.origin.startsWith('http') ? location.origin : 'https://your-qore-address';
  return (
    <div className="cols">
      <section className="col">
        <div className="row between">
          <h2>API tokens</h2>
          {can('integrations:write') && (
            <Button kind="primary" icon={Plus} onClick={() => setForm(true)}>
              New token
            </Button>
          )}
        </div>
        {tokens.length ? (
          <div className="list">
            {tokens.map((t) => (
              <div key={t.id} className="row between">
                <div>
                  <strong>{t.name}</strong> <Tag>{cap(t.role)}</Tag>
                  <p className="mut small">
                    {t.prefix}…, {t.by && `made by ${t.by.name}, `}
                    {t.lastUsedAt ? (
                      <>
                        last used <Ago at={t.lastUsedAt} />
                      </>
                    ) : (
                      'never used'
                    )}
                  </p>
                </div>
                <Button onClick={() => setRemove(t)}>Revoke</Button>
              </div>
            ))}
          </div>
        ) : (
          <p className="mut">A token lets CI or a script use QORE without a person signing in.</p>
        )}
      </section>
      <section className="col">
        <h2>Send results from CI</h2>
        <p className="mut">Any framework that writes a JUnit XML report can send it here. A Tester token is enough.</p>
        <pre
          tabIndex={0}
          aria-label="Example"
        >{`curl ${origin}/api/v1/projects/${projects[0]?.key ?? 'SHOP'}/import/junit \\
  -H "Authorization: Bearer $QORE_TOKEN" \\
  -F "file=@results.xml" \\
  -F "run=Nightly tests"`}</pre>
        <p className="mut">
          Everything in the app is also in the API. The full reference is an OpenAPI file at{' '}
          <code>/api/v1/openapi.json</code>.
        </p>
      </section>
      {form && (
        <Dialog
          title="New API token"
          onClose={() => {
            setForm(false);
            setMade(null);
          }}
        >
          {made ? (
            <div className="col" style={{ gap: 16 }}>
              <p>Copy this token now. It will not be shown again.</p>
              <CopyBox label="API token" value={made} />
              <div className="actions">
                <Button
                  kind="primary"
                  onClick={() => {
                    setForm(false);
                    setMade(null);
                  }}
                >
                  Done
                </Button>
              </div>
            </div>
          ) : (
            <Form
              submit="Create token"
              onCancel={() => setForm(false)}
              onSubmit={async (v) => {
                setMade((await send('POST', '/tokens', v)).token);
                refresh('/tokens');
              }}
            >
              {(e) => (
                <>
                  <Field label="Name" error={e.name} hint="Where you will use it">
                    <Input name="name" autoFocus placeholder="GitHub Actions" />
                  </Field>
                  <Field label="Role" hint="Tester can send results. Viewer can only read.">
                    <Select name="role" defaultValue="tester" options={['admin', 'lead', 'tester', 'viewer']} />
                  </Field>
                </>
              )}
            </Form>
          )}
        </Dialog>
      )}
      {remove && (
        <Confirm
          title={`Revoke ${remove.name}?`}
          body="Anything still using this token stops working right away."
          action="Revoke token"
          onClose={() => setRemove(null)}
          onConfirm={async () => {
            await send('DELETE', `/tokens/${remove.id}`);
            refresh('/tokens');
          }}
        />
      )}
    </div>
  );
}
