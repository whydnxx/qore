import { ExternalLink, Link2, Plus, RefreshCw, Unlink } from 'lucide-react';
import { useState } from 'react';
import { Link } from 'wouter';
import { refresh, send, useGet } from '../../api.ts';
import { useProject, useWorkspace } from '../../context.tsx';
import type { DefectIssue } from '@qore/shared/integrations';
import type { Defect } from '@qore/shared/types';
import {
  Ago,
  Button,
  Confirm,
  Dialog,
  Field,
  Form,
  Input,
  Problem,
  Select,
  Tag,
  Textarea,
  useToast,
} from '../../ui/index.tsx';

const place = (d: DefectIssue['destinations'][number]) => ({
  value: d.id,
  label: `${d.target}${d.issueType ? ` (${d.issueType})` : ''}, ${d.connectionName}`,
});

function CreateIssue({
  item,
  destinations,
  onClose,
}: {
  item: Defect;
  destinations: DefectIssue['destinations'];
  onClose(): void;
}) {
  const { api } = useProject(),
    { notify } = useToast();
  return (
    <Dialog title="Create an issue" onClose={onClose}>
      <Form
        submit="Create issue"
        onCancel={onClose}
        onSubmit={async (v) => {
          const r = await send<DefectIssue>('POST', `${api}/defects/${item.number}/issue`, v);
          refresh(api);
          notify(`Created ${r.link?.ref}`);
          onClose();
        }}
      >
        {(e) => (
          <>
            <Field label="Where" error={e.destinationId}>
              <Select name="destinationId" options={destinations.map(place)} />
            </Field>
            <Field label="Title" error={e.title}>
              <Input name="title" defaultValue={item.title} />
            </Field>
            <Field
              label="Description"
              error={e.description}
              hint={
                item.caseNumber
                  ? 'QORE adds the steps of the test case and links back to this defect.'
                  : 'QORE adds a link back to this defect.'
              }
            >
              <Textarea name="description" rows={7} defaultValue={item.description} />
            </Field>
          </>
        )}
      </Form>
    </Dialog>
  );
}
function LinkIssue({
  item,
  destinations,
  onClose,
}: {
  item: Defect;
  destinations: DefectIssue['destinations'];
  onClose(): void;
}) {
  const { api } = useProject(),
    { notify } = useToast();
  return (
    <Dialog title="Link an issue" onClose={onClose}>
      <Form
        submit="Link issue"
        onCancel={onClose}
        onSubmit={async (v) => {
          const r = await send<DefectIssue>('PUT', `${api}/defects/${item.number}/issue`, {
            issue: v.issue,
            destinationId: v.destinationId || undefined,
          });
          refresh(api);
          notify(`Linked to ${r.link?.ref}`);
          onClose();
        }}
      >
        {(e) => (
          <>
            <Field
              label="Issue"
              error={e.issue}
              hint={destinations.length ? 'Its address, or its number, such as #12' : 'Its address'}
            >
              <Input name="issue" defaultValue={item.externalUrl ?? ''} placeholder="https://" autoFocus />
            </Field>
            {destinations.length > 1 && (
              <Field label="If you gave a number, it is in" error={e.destinationId}>
                <Select name="destinationId" options={destinations.map(place)} />
              </Field>
            )}
            {destinations.length === 1 && <input type="hidden" name="destinationId" value={destinations[0].id} />}
          </>
        )}
      </Form>
    </Dialog>
  );
}
/** The issue in GitHub, GitLab or Jira that a defect is linked to, under the defect. */
export function DefectIssuePanel({ item }: { item: Defect }) {
  const { api, can } = useProject(),
    { base: ws, can: canInWorkspace } = useWorkspace(),
    { attempt } = useToast(),
    path = `${api}/defects/${item.number}/issue`,
    q = useGet<DefectIssue>(path, {
      refetchInterval: (s) => (s.state.data?.link?.state === 'creating' ? 3000 : false),
    }),
    [dialog, setDialog] = useState<'create' | 'link' | 'unlink' | null>(null),
    [busy, setBusy] = useState(false);
  if (q.error) return <Problem error={q.error} retry={q.refetch} />;
  if (!q.data) return null;
  const { link, destinations, connected } = q.data,
    edit = can('defects:write'),
    manage = canInWorkspace('integrations:write');
  // Nothing to show and nothing this person could do about it.
  if (!link && (!edit || (!connected && !manage))) return null;
  const setup = <Link href={`${ws}/settings/integrations`}>Settings, Integrations</Link>;
  return (
    <section className="col" style={{ marginTop: 28 }} aria-label="Issue">
      <h2>Issue</h2>
      {link?.state === 'creating' ? (
        <p className="mut" role="status">
          Creating the issue…
        </p>
      ) : link ? (
        <div className="linked-issue">
          <div className="row">
            <a href={link.url} target="_blank" rel="noreferrer noopener">
              <strong>{link.ref}</strong> <ExternalLink size={14} aria-hidden />
            </a>
            <Tag tone={link.state === 'done' ? 'good' : 'tint'}>{link.status}</Tag>
          </div>
          <p>{link.title}</p>
          <p className="mut small">
            {link.connectionId ? (
              <>
                {link.connectionName}
                {link.syncedAt && (
                  <>
                    , checked <Ago at={link.syncedAt} />
                  </>
                )}
              </>
            ) : (
              'Its connection was removed, so this status no longer updates.'
            )}
          </p>
          {link.error && (
            <p className="form-error" role="alert">
              {link.error}
            </p>
          )}
          {edit && (
            <div className="row">
              {link.connectionId && (
                <Button
                  icon={RefreshCw}
                  busy={busy}
                  onClick={async () => {
                    setBusy(true);
                    await attempt(send('POST', `${path}/refresh`));
                    setBusy(false);
                    refresh(api);
                  }}
                >
                  Check status
                </Button>
              )}
              <Button icon={Unlink} onClick={() => setDialog('unlink')}>
                Unlink
              </Button>
            </div>
          )}
        </div>
      ) : (
        <>
          {!connected ? (
            <p className="mut">Connect GitHub, GitLab or Jira in {setup} to send defects there.</p>
          ) : item.externalUrl ? (
            <p className="mut">Link the address on this defect to follow its status here.</p>
          ) : destinations.length ? (
            <p className="mut">Not linked to an issue yet.</p>
          ) : manage ? (
            <p className="mut">To create issues from here, choose where this project's defects go in {setup}.</p>
          ) : (
            <p className="mut">
              To create issues from here, an admin must first choose where this project's defects go.
            </p>
          )}
          {connected && (
            <div className="row" style={{ flexWrap: 'wrap' }}>
              {destinations.length > 0 && !item.externalUrl && (
                <Button icon={Plus} onClick={() => setDialog('create')}>
                  Create issue
                </Button>
              )}
              <Button icon={Link2} onClick={() => setDialog('link')}>
                Link existing issue
              </Button>
            </div>
          )}
        </>
      )}
      {dialog === 'create' && <CreateIssue item={item} destinations={destinations} onClose={() => setDialog(null)} />}
      {dialog === 'link' && <LinkIssue item={item} destinations={destinations} onClose={() => setDialog(null)} />}
      {dialog === 'unlink' && link && (
        <Confirm
          title={`Unlink ${link.ref}?`}
          body="The issue itself is not changed. Its status will no longer show here."
          action="Unlink issue"
          onClose={() => setDialog(null)}
          onConfirm={async () => {
            await send('DELETE', path);
            refresh(api);
          }}
        />
      )}
    </section>
  );
}
