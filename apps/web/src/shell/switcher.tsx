import { useState } from 'react';
import { Link, useLocation } from 'wouter';
import { queryClient, send } from '../api.ts';
import { useWorkspace } from '../context.tsx';
import type { Me, Project } from '@qore/shared/types';
import { Button, Dialog, Field, Form, Input } from '../ui/index.tsx';

export function Switcher({
  me,
  projects,
  project,
  onClose,
}: {
  me: Me;
  projects: Project[];
  project?: Project;
  onClose(): void;
}) {
  const { base, slug } = useWorkspace(),
    [add, setAdd] = useState(false),
    [, go] = useLocation();
  return (
    <Dialog title={add ? 'New workspace' : 'Switch to'} onClose={onClose}>
      {add ? (
        <Form
          submit="Create workspace"
          onCancel={() => setAdd(false)}
          onSubmit={async (v) => {
            const w = await send('POST', '/workspaces', v);
            await queryClient.invalidateQueries({ queryKey: ['/me'] });
            onClose();
            go(`/w/${w.slug}`);
          }}
        >
          {(e) => (
            <Field label="Workspace name" error={e.name}>
              <Input name="name" autoFocus />
            </Field>
          )}
        </Form>
      ) : (
        <div className="palette col">
          <h3>Projects</h3>
          <div>
            {projects
              .filter((p) => !p.archivedAt)
              .map((p) => (
                <Link
                  key={p.id}
                  href={`${base}/${p.key}/overview`}
                  className={p.id === project?.id ? 'on' : ''}
                  onClick={onClose}
                >
                  <span className="grow">{p.name}</span>
                  <span className="mut">{p.key}</span>
                </Link>
              ))}
            <Link href={`${base}/settings/projects`} onClick={onClose}>
              Manage projects
            </Link>
          </div>
          <h3>Workspaces</h3>
          <div>
            {me.workspaces.map((w) => (
              <Link key={w.id} href={`/w/${w.slug}`} className={w.slug === slug ? 'on' : ''} onClick={onClose}>
                <span className="grow">{w.name}</span>
                <span className="mut">{w.role}</span>
              </Link>
            ))}
          </div>
          <div>
            <Button onClick={() => setAdd(true)}>New workspace</Button>
          </div>
        </div>
      )}
    </Dialog>
  );
}
