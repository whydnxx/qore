import { Layers, Pencil, Plus, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { Link } from 'wouter';
import { refresh, send, useGet } from '../../api.ts';
import { useProject } from '../../context.tsx';
import type { CaseDraft } from '../../registry.tsx';
import { StepsEditor, emptyStep, isFilled } from './steps-editor.tsx';
import type { SharedStep } from '@qore/shared/library';
import type { CaseSummary, Step } from '@qore/shared/types';
import {
  Button,
  Confirm,
  Dialog,
  Empty,
  Field,
  Form,
  IconButton,
  Input,
  Loading,
  Page,
  plural,
  Problem,
  useToast,
} from '../../ui/index.tsx';
import { Steps } from '../../ui/steps.tsx';

const usePath = () => `${useProject().api}/shared-steps`;

function SharedForm({ item, onClose }: { item?: SharedStep; onClose(): void }) {
  const { api } = useProject(),
    path = usePath(),
    { notify } = useToast(),
    [steps, setSteps] = useState<Step[]>(item?.steps ?? [emptyStep()]);
  return (
    <Dialog wide title={item ? `Edit ${item.title}` : 'New shared steps'} onClose={onClose}>
      <Form
        submit={item ? 'Save shared steps' : 'Add shared steps'}
        onCancel={onClose}
        onSubmit={async (v) => {
          const b = { title: v.title, steps: steps.filter(isFilled) };
          await (item ? send('PATCH', `${path}/${item.id}`, { ...b, version: item.version }) : send('POST', path, b));
          refresh(api);
          notify(item?.used ? `Saved, and updated ${plural(item.used, 'case')}` : 'Shared steps saved');
          onClose();
        }}
      >
        {(e) => (
          <>
            <Field label="Name" error={e.title}>
              <Input name="title" defaultValue={item?.title} placeholder="Sign in as a shopper" autoFocus />
            </Field>
            <div className="col">
              <h3>Steps</h3>
              <StepsEditor steps={steps} onChange={setSteps} />
              {e.steps && (
                <span className="error" role="alert">
                  {e.steps}
                </span>
              )}
            </div>
            {!!item?.used && (
              <p className="notice">
                {plural(item.used, 'case')} will change too. Runs that have already started keep their own copy.
              </p>
            )}
          </>
        )}
      </Form>
    </Dialog>
  );
}
function UsedBy({ item, onClose }: { item: SharedStep; onClose(): void }) {
  const { api, base, key } = useProject(),
    q = useGet<{ total: number; items: CaseSummary[] }>(`${api}/cases?shared=${item.id}&limit=500`);
  return (
    <Dialog title={`Cases that use ${item.title}`} onClose={onClose}>
      {q.data ? (
        <div className="list">
          {q.data.items.map((k) => (
            <div key={k.id}>
              <Link href={`${base}/cases/${k.number}`}>
                {key}-{k.number} {k.title}
              </Link>
            </div>
          ))}
        </div>
      ) : (
        <Loading />
      )}
    </Dialog>
  );
}
export function SharedStepsPage() {
  const { api, can } = useProject(),
    path = usePath(),
    q = useGet<SharedStep[]>(path),
    edit = can('cases:write');
  const [form, setForm] = useState<{ item?: SharedStep } | null>(null),
    [remove, setRemove] = useState<SharedStep | null>(null),
    [used, setUsed] = useState<SharedStep | null>(null),
    [text, setText] = useState('');
  if (q.error) return <Problem error={q.error} retry={q.refetch} />;
  if (!q.data) return <Loading />;
  const add = edit && (
      <Button kind="primary" icon={Plus} onClick={() => setForm({})}>
        New shared steps
      </Button>
    ),
    shown = q.data.filter((s) => s.title.toLowerCase().includes(text.trim().toLowerCase()));
  return (
    <Page title="Shared steps" sub="Write steps once and use them in many cases" actions={q.data.length > 0 && add}>
      {!q.data.length ? (
        <Empty title="No shared steps yet" action={add}>
          {edit
            ? 'Good for steps that many cases start with, such as signing in. Change them here and every case follows.'
            : 'A lead can add steps that many cases use.'}
        </Empty>
      ) : (
        <>
          {q.data.length > 8 && (
            <Input
              type="search"
              aria-label="Search shared steps"
              placeholder="Search by name"
              value={text}
              onChange={(e) => setText(e.target.value)}
            />
          )}
          <div className="list">
            {shown.map((s) => (
              <article key={s.id} className="col">
                <div className="row between">
                  <div className="grow">
                    <h2>{s.title}</h2>
                    {s.used ? (
                      <button type="button" className="link-btn" onClick={() => setUsed(s)}>
                        Used in {plural(s.used, 'case')}
                      </button>
                    ) : (
                      <span className="mut small">Not used yet</span>
                    )}
                  </div>
                  {edit && (
                    <div className="row" style={{ gap: 0 }}>
                      <IconButton icon={Pencil} label={`Edit ${s.title}`} onClick={() => setForm({ item: s })} />
                      {can('delete') && (
                        <IconButton icon={Trash2} label={`Delete ${s.title}`} onClick={() => setRemove(s)} />
                      )}
                    </div>
                  )}
                </div>
                <Steps steps={s.steps} />
              </article>
            ))}
            {!shown.length && <p className="mut">No shared steps match.</p>}
          </div>
        </>
      )}
      {form && <SharedForm {...form} onClose={() => setForm(null)} />}
      {used && <UsedBy item={used} onClose={() => setUsed(null)} />}
      {remove && (
        <Confirm
          title={`Delete ${remove.title}?`}
          body={
            remove.used
              ? `${plural(remove.used, 'case')} will keep these steps as their own, and no longer change together.`
              : 'No case uses these steps.'
          }
          action="Delete shared steps"
          onClose={() => setRemove(null)}
          onConfirm={async () => {
            await send('DELETE', `${path}/${remove.id}`);
            refresh(api);
          }}
        />
      )}
    </Page>
  );
}

/** Beside the steps in the case editor: put shared steps in, or make some from what is written. */
export function SharedStepTools({ draft, apply }: { draft: CaseDraft; apply(c: Partial<CaseDraft>): void }) {
  const { api } = useProject(),
    path = usePath(),
    { notify } = useToast(),
    list = useGet<SharedStep[]>(path).data ?? [],
    [dialog, setDialog] = useState<'use' | 'make' | null>(null),
    [text, setText] = useState('');
  const own = draft.steps.flatMap((s, i) => (!s.shared && isFilled(s) ? [{ s, i }] : [])),
    close = () => setDialog(null);
  const use = (s: SharedStep) => {
    apply({
      steps: [...draft.steps.filter(isFilled), { shared: s.id, action: s.title, expected: '', steps: s.steps }],
    });
    close();
  };
  const shown = list.filter((s) => s.title.toLowerCase().includes(text.trim().toLowerCase()));
  return (
    <>
      {list.length > 0 && (
        <Button kind="quiet" icon={Layers} onClick={() => setDialog('use')}>
          Use shared steps
        </Button>
      )}
      {own.length > 0 && (
        <Button kind="quiet" onClick={() => setDialog('make')}>
          Share steps
        </Button>
      )}
      {dialog === 'use' && (
        <Dialog title="Use shared steps" onClose={close}>
          <div className="col">
            {list.length > 6 && (
              <Input
                type="search"
                aria-label="Search shared steps"
                placeholder="Search by name"
                value={text}
                onChange={(e) => setText(e.target.value)}
              />
            )}
            <div className="choose">
              {shown.map((s) => (
                <button key={s.id} type="button" onClick={() => use(s)}>
                  <strong>{s.title}</strong>
                  <span className="mut small">
                    {plural(s.steps.length, 'step')}: {s.steps.map((x) => x.action || x.expected).join(', ')}
                  </span>
                </button>
              ))}
              {!shown.length && <p className="mut">No shared steps match.</p>}
            </div>
            <p className="hint">They are added after the last step. Move them with the arrows.</p>
          </div>
        </Dialog>
      )}
      {dialog === 'make' && (
        <Dialog title="Share steps" onClose={close}>
          <Form
            submit="Share these steps"
            onCancel={close}
            onSubmit={async (v) => {
              const chosen = own.filter(({ i }) => v[`step${i}`] === 'on');
              const s = await send<SharedStep>('POST', path, { title: v.title, steps: chosen.map((x) => x.s) });
              const gone = new Set(chosen.map((x) => x.i));
              apply({
                steps: draft.steps.flatMap((x, i) =>
                  i === chosen[0].i
                    ? [{ shared: s.id, action: s.title, expected: '', steps: s.steps }]
                    : gone.has(i)
                      ? []
                      : [x],
                ),
              });
              refresh(api);
              notify('Shared. Save the case to use them here');
              close();
            }}
          >
            {(e) => (
              <>
                <Field label="Name" error={e.title} hint="What the steps do together">
                  <Input name="title" placeholder="Sign in as a shopper" autoFocus />
                </Field>
                <fieldset className="plainset col" style={{ gap: 0 }}>
                  <legend className="label">Steps to share</legend>
                  {own.map(({ s, i }) => (
                    <label key={i} className="check">
                      <input type="checkbox" name={`step${i}`} defaultChecked />
                      <span>
                        {i + 1}. {s.action || s.expected}
                      </span>
                    </label>
                  ))}
                  {e.steps && (
                    <span className="error" role="alert">
                      {e.steps}
                    </span>
                  )}
                </fieldset>
              </>
            )}
          </Form>
        </Dialog>
      )}
    </>
  );
}
