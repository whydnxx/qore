import { useState } from 'react';
import { useLocation } from 'wouter';
import { queryClient, send } from '../../api.ts';
import { useWorkspace } from '../../context.tsx';
import { Button, Dialog, Field, Form, Input, useToast } from '../../ui/index.tsx';

export function General() {
  const { name, slug, can } = useWorkspace(),
    { notify } = useToast(),
    [, go] = useLocation(),
    [remove, setRemove] = useState(false),
    me = () => queryClient.invalidateQueries({ queryKey: ['/me'] });
  return (
    <div className="narrow">
      <Form
        submit={can('members:write') ? 'Save name' : undefined}
        onSubmit={async (v) => {
          await send('PATCH', '/workspace', v);
          await me();
          notify('Workspace renamed');
        }}
      >
        <Field label="Workspace name">
          <Input name="name" defaultValue={name} disabled={!can('members:write')} />
        </Field>
        <Field label="Address" hint="Used in links and by the API">
          <Input value={slug} disabled readOnly />
        </Field>
      </Form>
      {can('workspace:delete') && (
        <section className="col">
          <h2>Delete this workspace</h2>
          <p className="mut">Every project, case, run and defect is deleted for good.</p>
          <div>
            <Button kind="danger" onClick={() => setRemove(true)}>
              Delete workspace
            </Button>
          </div>
        </section>
      )}
      {remove && (
        <Dialog title={`Delete ${name}?`} onClose={() => setRemove(false)}>
          <Form
            danger
            submit="Delete workspace"
            onCancel={() => setRemove(false)}
            onSubmit={async (v) => {
              await send('DELETE', `/workspace?confirm=${encodeURIComponent(v.confirm)}`);
              await me();
              go('/');
            }}
          >
            <p>This cannot be undone.</p>
            <Field label={`Type ${slug} to confirm`}>
              <Input name="confirm" autoFocus />
            </Field>
          </Form>
        </Dialog>
      )}
    </div>
  );
}
