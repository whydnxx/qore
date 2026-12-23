import { Plus, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import { refresh, send } from '../../api.ts';
import { useProject } from '../../context.tsx';
import { RUN_INPUT, type Pipeline, type PipelineOptions } from '@qore/shared/automation';
import type { Connection } from '@qore/shared/types';
import { Button, Dialog, Field, Form, IconButton, Input, plural, Select, useToast } from '../../ui/index.tsx';

export function PipelineForm({
  item,
  connections,
  onClose,
}: {
  item?: Pipeline;
  connections: Connection[];
  onClose(): void;
}) {
  const { api } = useProject(),
    { attempt } = useToast(),
    [connectionId, setConnection] = useState(item?.connectionId ?? connections[0].id),
    conn = connections.find((c) => c.id === connectionId) ?? connections[0],
    github = conn.kind === 'github';
  const [repository, setRepository] = useState(item?.repository ?? ''),
    [ref, setRef] = useState(item?.ref ?? ''),
    [workflow, setWorkflow] = useState(item?.workflow ?? ''),
    [values, setValues] = useState(Object.entries(item?.inputs ?? {})),
    [found, setFound] = useState<PipelineOptions | null>(null),
    [looking, setLooking] = useState(false);
  useEffect(() => setFound(null), [connectionId, repository]);
  const look = async () => {
    setLooking(true);
    const o = await attempt(
      send<PipelineOptions>(
        'GET',
        `${api}/pipeline-options?connectionId=${conn.id}&repository=${encodeURIComponent(repository)}`,
      ),
    );
    setLooking(false);
    if (!o) return;
    setFound(o);
    if (!ref) setRef(o.defaultBranch);
    if (!workflow && o.workflows[0]) setWorkflow(o.workflows[0].file);
  };
  return (
    <Dialog title={item ? `Edit ${item.name}` : 'New pipeline'} onClose={onClose}>
      <Form
        submit={item ? 'Save pipeline' : 'Add pipeline'}
        onCancel={onClose}
        onSubmit={async (v) => {
          const body = {
            name: v.name,
            provider: conn.kind,
            connectionId: conn.id,
            repository,
            workflow: github ? workflow : '',
            ref,
            runInput: v.runInput,
            environment: v.environment,
            inputs: Object.fromEntries(values.filter(([k]) => k.trim()).map(([k, x]) => [k.trim(), x])),
          };
          await (item ? send('PATCH', `${api}/pipelines/${item.id}`, body) : send('POST', `${api}/pipelines`, body));
          refresh(api);
          onClose();
        }}
      >
        {(e) => (
          <>
            <Field label="Name" error={e.name}>
              <Input name="name" defaultValue={item?.name} placeholder="End-to-end tests" autoFocus />
            </Field>
            <Field label="Connection" error={e.connectionId}>
              <Select
                value={conn.id}
                onChange={(x) => setConnection(x.target.value)}
                options={connections.map((c) => ({
                  value: c.id,
                  label: `${c.name} (${c.kind === 'github' ? 'GitHub' : 'GitLab'})`,
                }))}
              />
            </Field>
            <Field
              label={github ? 'Repository' : 'Project'}
              error={e.repository}
              hint={github ? 'As owner/name, or paste its address' : 'As group/name, or paste its address'}
            >
              <Input
                value={repository}
                onChange={(x) => setRepository(x.target.value)}
                placeholder={github ? 'acme/web-shop' : 'acme/shop/web'}
              />
            </Field>
            <div className="row">
              <Button busy={looking} disabled={!repository.trim()} onClick={look}>
                {looking ? 'Looking' : github ? 'Find workflows and branches' : 'Find branches'}
              </Button>
              {found && (
                <span className="mut small" role="status">
                  Found {plural(found.branches.length, 'branch', 'branches')}
                  {github && ` and ${plural(found.workflows.length, 'workflow')}`}
                </span>
              )}
            </div>
            {github && (
              <Field label="Workflow" error={e.workflow} hint="Its file name in .github/workflows">
                {found?.workflows.length ? (
                  <Select
                    value={workflow}
                    onChange={(x) => setWorkflow(x.target.value)}
                    options={[
                      ...(found.workflows.some((w) => w.file === workflow)
                        ? []
                        : [{ value: workflow, label: workflow || 'Choose a workflow' }]),
                      ...found.workflows.map((w) => ({ value: w.file, label: `${w.name} (${w.file})` })),
                    ]}
                  />
                ) : (
                  <Input value={workflow} onChange={(x) => setWorkflow(x.target.value)} placeholder="e2e.yml" />
                )}
              </Field>
            )}
            <div className="two">
              <Field label="Branch or tag" error={e.ref}>
                <Input value={ref} onChange={(x) => setRef(x.target.value)} list="auto-branches" placeholder="main" />
              </Field>
              <Field label="Environment" error={e.environment} hint="Shown on the run">
                <Input name="environment" defaultValue={item?.environment} placeholder="staging" />
              </Field>
            </div>
            <datalist id="auto-branches">
              {found?.branches.map((b) => (
                <option key={b} value={b} />
              ))}
            </datalist>
            <Field
              label="Pass the run number as"
              error={e.runInput}
              hint={
                github
                  ? 'An input of the workflow. GitHub refuses to start if the workflow does not list it. Leave empty to send none.'
                  : 'A CI/CD variable. Leave empty to send none.'
              }
            >
              <Input name="runInput" defaultValue={item ? item.runInput : RUN_INPUT} />
            </Field>
            <fieldset className="plainset col">
              <legend className="label" style={{ marginBottom: 6 }}>
                Other {github ? 'inputs' : 'variables'} to send
              </legend>
              {values.map(([k, v], i) => (
                <div key={i} className="auto-values">
                  <Input
                    aria-label={`Name ${i + 1}`}
                    placeholder="browser"
                    value={k}
                    onChange={(x) => setValues(values.map((y, j) => (j === i ? [x.target.value, y[1]] : y)))}
                  />
                  <Input
                    aria-label={`Value ${i + 1}`}
                    placeholder="chromium"
                    value={v}
                    onChange={(x) => setValues(values.map((y, j) => (j === i ? [y[0], x.target.value] : y)))}
                  />
                  <IconButton
                    icon={X}
                    label={`Remove value ${i + 1}`}
                    onClick={() => setValues(values.filter((_, j) => j !== i))}
                  />
                </div>
              ))}
              {Object.entries(e)
                .filter(([k]) => k.startsWith('inputs'))
                .map(([k, m]) => (
                  <span key={k} className="error" role="alert">
                    {m}
                  </span>
                ))}
              <div>
                <Button icon={Plus} onClick={() => setValues([...values, ['', '']])}>
                  Add value
                </Button>
              </div>
              <span className="hint">
                Everyone in the workspace can read these. Keep passwords in {github ? 'GitHub' : 'GitLab'}.
              </span>
            </fieldset>
          </>
        )}
      </Form>
    </Dialog>
  );
}
