import { Plus } from 'lucide-react';
import { useState } from 'react';
import { Link, useLocation } from 'wouter';
import { refresh, send, useGet } from '../../api.ts';
import { useWorkspace } from '../../context.tsx';
import type { Project } from '@qore/shared/types';
import { Button, Dialog, Field, Form, Input, plural, Tag, Textarea, useToast } from '../../ui/index.tsx';

export function Projects() {
  const { can, base } = useWorkspace(),
    { attempt } = useToast(),
    { data = [] } = useGet<Project[]>('/projects'),
    [form, setForm] = useState<{ item?: Project } | null>(null);
  return (
    <section className="col">
      <div className="row between">
        <h2>{plural(data.length, 'project')}</h2>
        {can('projects:write') && (
          <Button kind="primary" icon={Plus} onClick={() => setForm({})}>
            New project
          </Button>
        )}
      </div>
      <div className="list">
        {data.map((p) => (
          <div key={p.id} className="row between">
            <div>
              <Link href={`${base}/${p.key}/overview`} style={{ fontWeight: 600 }}>
                {p.name}
              </Link>{' '}
              {p.archivedAt && <Tag>Archived</Tag>}
              <p className="mut small">
                {p.key}, {plural(p.caseCount, 'case')}, {plural(p.openRuns, 'open run')},{' '}
                {plural(p.openDefects, 'open defect')}
              </p>
            </div>
            {can('projects:write') && (
              <div className="row">
                <Button onClick={() => setForm({ item: p })}>Edit</Button>
                <Button
                  onClick={async () => {
                    await attempt(send('PATCH', `/projects/${p.key}`, { archived: !p.archivedAt }));
                    refresh();
                  }}
                >
                  {p.archivedAt ? 'Restore' : 'Archive'}
                </Button>
              </div>
            )}
          </div>
        ))}
      </div>
      {form && <ProjectForm {...form} onClose={() => setForm(null)} />}
    </section>
  );
}

export function ProjectForm({ item, onClose }: { item?: Project; onClose?(): void }) {
  const { base } = useWorkspace(),
    [, go] = useLocation(),
    [name, setName] = useState(item?.name ?? ''),
    [key, setKey] = useState<string | null>(null),
    guess = (name.match(/[a-z0-9]+/gi) ?? [])
      .map((w, _, a) => (a.length > 1 ? w[0] : w.slice(0, 4)))
      .join('')
      .toUpperCase()
      .replace(/^\d+/, '')
      .slice(0, 6);
  const form = (
    <Form
      submit={item ? 'Save project' : 'Create project'}
      onCancel={onClose}
      onSubmit={async (v) => {
        const p = await send<Project>(item ? 'PATCH' : 'POST', item ? `/projects/${item.key}` : '/projects', v);
        await refresh('/projects');
        onClose?.();
        if (!item) go(`${base}/${p.key}/cases`);
      }}
    >
      {(e) => (
        <>
          <Field label="Name" error={e.name}>
            <Input
              name="name"
              value={name}
              onChange={(x) => setName(x.target.value)}
              autoFocus
              placeholder="Storefront"
            />
          </Field>
          {!item && (
            <Field
              label="Key"
              error={e.key}
              hint={`Starts every case ID, like ${key ?? (guess || 'SHOP')}-12. It cannot be changed later.`}
            >
              <Input
                name="key"
                value={key ?? guess}
                onChange={(x) => setKey(x.target.value.toUpperCase())}
                maxLength={10}
              />
            </Field>
          )}
          <Field label="Description" error={e.description}>
            <Textarea name="description" rows={2} defaultValue={item?.description} />
          </Field>
        </>
      )}
    </Form>
  );
  return onClose ? (
    <Dialog title={item ? 'Edit project' : 'New project'} onClose={onClose}>
      {form}
    </Dialog>
  ) : (
    form
  );
}
