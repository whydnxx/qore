import { RotateCw } from 'lucide-react';
import { useState } from 'react';
import { refresh, send, useGet } from '../../api.ts';
import { type Delivery } from '@qore/shared/integrations';
import { Ago, Button, Dialog, IconButton, Loading, Problem, Select, Tag, useToast } from '../../ui/index.tsx';
import { eventLabel } from './alerts.tsx';

const STATES = {
  sent: { label: 'Delivered', tone: 'good' },
  waiting: { label: 'Waiting', tone: 'warn' },
  failed: { label: 'Failed', tone: 'bad' },
} as const;

export function Deliveries() {
  const [status, setStatus] = useState(''),
    { attempt, notify } = useToast(),
    q = useGet<Delivery[]>(`/alert-deliveries?limit=50${status && `&status=${status}`}`, {
      // Deliveries happen in the background and send no live event of their own.
      refetchInterval: (s) => (s.state.data?.some((d) => d.status === 'waiting') ? 5000 : 30_000),
    }),
    [open, setOpen] = useState<Delivery | null>(null);
  if (q.error) return <Problem error={q.error} retry={q.refetch} />;
  if (!q.data) return <Loading />;
  const retry = async (d: Delivery) => {
    if (await attempt(send('POST', `/alert-deliveries/${d.id}/retry`))) notify('Sending it again');
    refresh('/alert-deliveries');
  };
  return (
    <section className="col">
      <div className="row between">
        <div>
          <h2>Delivery log</h2>
          <p className="mut">
            The latest 50 messages. QORE tries six times over about seven hours, and keeps the log for 30 days.
          </p>
        </div>
        <Select
          aria-label="Show"
          value={status}
          onChange={(e) => setStatus(e.target.value)}
          options={[
            { value: '', label: 'All' },
            ...Object.entries(STATES).map(([value, s]) => ({ value, label: s.label })),
          ]}
        />
      </div>
      {q.data.length ? (
        <div className="list">
          {q.data.map((d) => (
            <div key={d.id} className="row between">
              <div className="grow">
                <Tag tone={STATES[d.status].tone}>{STATES[d.status].label}</Tag> {d.payload.actor.name} {d.summary}
                <p className="mut small">
                  To {d.connectionName}, <Ago at={d.createdAt} />
                  {d.attempts > 1 && `, ${d.attempts} tries`}
                  {d.status === 'waiting' && d.error && d.nextAt && (
                    <>
                      , next try <Ago at={d.nextAt} />
                    </>
                  )}
                </p>
                {d.error && <p className="small">{d.error}</p>}
              </div>
              <div className="row" style={{ gap: 2 }}>
                <Button aria-label={`Details of ${d.summary}`} onClick={() => setOpen(d)}>
                  Details
                </Button>
                {d.status !== 'sent' && (
                  <IconButton icon={RotateCw} label={`Send again: ${d.summary}`} onClick={() => retry(d)} />
                )}
              </div>
            </div>
          ))}
        </div>
      ) : (
        <p className="mut">{status ? 'No messages like that.' : 'Nothing has been sent yet.'}</p>
      )}
      {open && (
        <Dialog title="Message details" onClose={() => setOpen(null)} wide>
          <div className="col">
            <p className="mut">
              {eventLabel(open.event)} ({open.event}), {open.attempts === 1 ? '1 try' : `${open.attempts} tries`}
              {open.responseStatus && `, last answer ${open.responseStatus}`}
              {open.sentAt && (
                <>
                  , delivered <Ago at={open.sentAt} />
                </>
              )}
            </p>
            {open.error && <p>{open.error}</p>}
            <pre tabIndex={0}>{JSON.stringify(open.payload, null, 2)}</pre>
          </div>
        </Dialog>
      )}
    </section>
  );
}
