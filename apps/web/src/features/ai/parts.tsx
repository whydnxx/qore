import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Link } from 'wouter';
import { send, useGet, type RequestError } from '../../api.ts';
import { useWorkspace } from '../../context.tsx';
import type { AiRequest, AiStatus } from '@qore/shared/ai';
import { Button, Confirm, Dialog } from '../../ui/index.tsx';

export const useAiStatus = () => useGet<AiStatus>('/ai', { staleTime: 60_000 }).data;

type State<T> = { phase: 'idle' | 'working' | 'done' | 'failed'; result: T | null; error: string };
const idle = { phase: 'idle', result: null, error: '' } as const;
/** Starts a request and waits for its answer. Leaving the screen stops it, so nobody pays for an answer they won't see. */
export function useAi<T>() {
  const [state, set] = useState<State<T>>(idle),
    current = useRef<{ id: string | null } | null>(null);
  const stop = () => {
    const job = current.current;
    current.current = null;
    if (job?.id) send('DELETE', `/ai/requests/${job.id}`).catch(() => {});
  };
  useEffect(() => stop, []);
  const start = async (path: string, body: unknown = {}) => {
    stop();
    const job = { id: null as string | null };
    current.current = job;
    set({ phase: 'working', result: null, error: '' });
    try {
      let r = await send<AiRequest<T>>('POST', path, body);
      job.id = r.id;
      // It was stopped while the request was on its way.
      if (current.current !== job) return void send('DELETE', `/ai/requests/${r.id}`).catch(() => {});
      for (let missed = 0; r.status === 'running';) {
        await new Promise((done) => setTimeout(done, 1200));
        if (current.current !== job) return;
        try {
          r = await send<AiRequest<T>>('GET', `/ai/requests/${r.id}`);
          missed = 0;
        } catch (e) {
          // A phone that slept or changed network finds its answer waiting.
          const s = (e as RequestError).status;
          if ((s !== 0 && s < 500) || ++missed > 30) throw e;
        }
      }
      if (current.current !== job) return;
      current.current = null;
      if (r.status === 'done') set({ phase: 'done', result: r.result, error: '' });
      else set({ phase: 'failed', result: null, error: r.error ?? 'This request was stopped.' });
    } catch (e) {
      if (current.current !== job) return;
      current.current = null;
      set({ phase: 'failed', result: null, error: (e as Error).message });
    }
  };
  return {
    ...state,
    start,
    stop: () => {
      stop();
      set(idle);
    },
  };
}

function Working({ onStop }: { onStop(): void }) {
  const [s, set] = useState(0);
  useEffect(() => {
    const t = setInterval(() => set((n) => n + 1), 1000);
    return () => clearInterval(t);
  }, []);
  return (
    <div className="ai-working">
      <i aria-hidden />
      <p role="status">
        {s < 60 ? 'The model is working.' : 'Still working. Long texts can take a few minutes.'}{' '}
        <span className="mut" aria-hidden>
          {s} s
        </span>
      </p>
      <Button onClick={onStop}>Stop</Button>
    </div>
  );
}
/** A button that opens an AI dialog. People only see it when AI can be used, or when they are the one who can set it up. */
export function AiButton({ label, onClick }: { label: string; onClick(): void }) {
  const s = useAiStatus(),
    { can } = useWorkspace();
  if (!s?.enabled || (!s.ready && !can('integrations:write'))) return null;
  return <Button onClick={onClick}>{label}</Button>;
}
/** The frame around every AI dialog: setup when it is missing, where the text goes, waiting, and what went wrong. */
export function AiDialog({
  title,
  ai,
  unsaved,
  onClose,
  children,
  retry,
}: {
  title: string;
  ai: { phase: string; error: string; stop(): void };
  /** What would be lost on closing, such as "3 drafts". */
  unsaved?: string | false | null;
  onClose(): void;
  children: ReactNode;
  retry?(): void;
}) {
  const s = useAiStatus(),
    { base } = useWorkspace(),
    [leaving, setLeaving] = useState(false);
  return (
    <>
      <Dialog wide title={title} onClose={() => (unsaved ? setLeaving(true) : onClose())}>
        {s && !s.ready ? (
          <div className="col" style={{ gap: 16 }}>
            <p>Connect an AI service and choose a model first. It takes an API key and about a minute.</p>
            <div className="actions">
              <Link className="btn primary" href={`${base}/settings/ai`}>
                Set up AI
              </Link>
            </div>
          </div>
        ) : (
          <div className="col" style={{ gap: 18 }}>
            {ai.phase === 'failed' && (
              <div className="form-error row between" role="alert">
                <span className="grow">{ai.error}</span>
                {retry && <Button onClick={retry}>Try again</Button>}
              </div>
            )}
            {ai.phase === 'working' && <Working onStop={ai.stop} />}
            <div className="col" style={{ gap: 18 }} hidden={ai.phase === 'working'}>
              {children}
            </div>
            {s && (
              <p className="mut small">
                {ai.phase === 'done' ? 'Written by' : 'This is sent to'} {s.service} ({s.model}).{' '}
                {ai.phase === 'done' ? 'Check it before you use it.' : 'Leave out passwords and customer data.'}
              </p>
            )}
          </div>
        )}
      </Dialog>
      {leaving && (
        <Confirm
          title={`Close and lose ${unsaved}?`}
          body="Nothing here has been saved yet."
          action="Close without saving"
          onClose={() => setLeaving(false)}
          onConfirm={async () => onClose()}
        />
      )}
    </>
  );
}
export const Bullets = ({ title, items }: { title: string; items: string[] }) =>
  items.length ? (
    <div className="col" style={{ gap: 6 }}>
      <h3>{title}</h3>
      <ul className="ai-list">
        {items.map((x, i) => (
          <li key={i}>{x}</li>
        ))}
      </ul>
    </div>
  ) : null;
