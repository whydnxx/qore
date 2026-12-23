import { refresh, send } from '../../api.ts';
import { useProject } from '../../context.tsx';
import { type Suite } from '@qore/shared/types';
import { Dialog, Field, Form, Input, Select } from '../../ui/index.tsx';
import { flatten } from '../../ui/suites.ts';

export function SuiteForm({
  suite,
  parentId,
  suites,
  onClose,
}: {
  suite?: Suite;
  parentId?: string | null;
  suites: Suite[];
  onClose(): void;
}) {
  const { api } = useProject();
  return (
    <Dialog title={suite ? 'Edit suite' : 'New suite'} onClose={onClose}>
      <Form
        submit={suite ? 'Save suite' : 'Add suite'}
        onCancel={onClose}
        onSubmit={async (v) => {
          const b = { name: v.name, parentId: v.parentId || null };
          await (suite ? send('PATCH', `${api}/suites/${suite.id}`, b) : send('POST', `${api}/suites`, b));
          await refresh(api);
          onClose();
        }}
      >
        {(e) => (
          <>
            <Field label="Name" error={e.name}>
              <Input name="name" defaultValue={suite?.name} autoFocus />
            </Field>
            <Field label="Inside" error={e.parentId}>
              <Select
                name="parentId"
                defaultValue={suite ? (suite.parentId ?? '') : (parentId ?? '')}
                options={[
                  { value: '', label: 'Top level' },
                  ...flatten(suites)
                    .filter((s) => s.id !== suite?.id)
                    .map((s) => ({ value: s.id, label: s.path })),
                ]}
              />
            </Field>
          </>
        )}
      </Form>
    </Dialog>
  );
}
