import { refresh, send } from '../api.ts';
import { useMembers, useProject } from '../context.tsx';
import { AddFiles, useUploads } from './files.tsx';
import { SEVERITIES, type Defect } from '@qore/shared/types';
import { Dialog, Field, Form, Input, Select, Textarea } from './index.tsx';

export function DefectForm({
  item,
  from,
  onClose,
  onSaved,
}: {
  item?: Defect;
  from?: {
    caseNumber?: number;
    runNumber?: number;
    variant?: number;
    title?: string;
    description?: string;
    severity?: Defect['severity'];
  };
  onClose(): void;
  onSaved?(d: Defect): void;
}) {
  const { api, key } = useProject(),
    people = useMembers(),
    uploads = useUploads(),
    link = from?.caseNumber;
  return (
    <Dialog title={item ? `Edit BUG-${item.number}` : 'Log a defect'} onClose={onClose}>
      <Form
        submit={item ? 'Save defect' : 'Log defect'}
        onCancel={onClose}
        onSubmit={async (v) => {
          const n = v.caseNumber?.match(/(\d+)\s*$/)?.[1],
            b = {
              title: v.title,
              description: v.description,
              severity: v.severity,
              assigneeId: v.assigneeId || null,
              externalUrl: v.externalUrl || null,
              ...(!item && {
                caseNumber: link ?? (n ? Number(n) : undefined),
                runNumber: from?.runNumber,
                variant: from?.variant,
                attachmentIds: await uploads.ready(),
              }),
            };
          const d = await send<Defect>(
            item ? 'PATCH' : 'POST',
            item ? `${api}/defects/${item.number}` : `${api}/defects`,
            b,
          );
          refresh(api);
          onClose();
          onSaved?.(d);
        }}
      >
        {(e) => (
          <>
            <Field label="Title" error={e.title}>
              <Input name="title" defaultValue={item?.title ?? from?.title} autoFocus />
            </Field>
            <Field label="What happens" error={e.description} hint="How to see it, and what should happen instead">
              <Textarea name="description" rows={5} defaultValue={item?.description ?? from?.description} />
            </Field>
            <div className="two">
              <Field label="Severity">
                <Select
                  name="severity"
                  defaultValue={item?.severity ?? from?.severity ?? 'major'}
                  options={SEVERITIES}
                />
              </Field>
              <Field label="Assign to">
                <Select
                  key={people.length}
                  name="assigneeId"
                  defaultValue={item?.assignee?.id ?? ''}
                  options={[
                    { value: '', label: 'Nobody yet' },
                    ...people.filter((p) => p.role !== 'viewer').map((p) => ({ value: p.id, label: p.name })),
                  ]}
                />
              </Field>
            </div>
            {!item &&
              (link ? (
                <p className="mut">
                  Linked to {key}-{link}
                  {from.runNumber && ` in run ${from.runNumber}`}.
                </p>
              ) : (
                <Field label="Test case" error={e.caseNumber} hint="Optional">
                  <Input name="caseNumber" placeholder={`${key}-12`} />
                </Field>
              ))}
            <Field label="Link to an issue elsewhere" error={e.externalUrl} hint="Optional">
              <Input name="externalUrl" type="url" defaultValue={item?.externalUrl ?? ''} placeholder="https://" />
            </Field>
            {!item && <AddFiles uploads={uploads} />}
          </>
        )}
      </Form>
    </Dialog>
  );
}
