import { useGet } from '../../api.ts';
import { Connections } from '../../ui/connections.tsx';
import type { Connection } from '@qore/shared/types';
import { Destinations } from './destinations.tsx';
import { Alerts } from './alerts.tsx';
import { Deliveries } from './deliveries.tsx';
export function IntegrationSettings() {
  const connections = useGet<Connection[]>('/connections?group=tools').data ?? [];
  return (
    <div className="integrations">
      <Connections
        group="tools"
        title="Connected services"
        about="QORE keeps each token encrypted, and never shows it again."
      />
      <Destinations connections={connections} />
      <Alerts connections={connections} />
      <Deliveries />
      {connections.some((c) => c.kind === 'webhook') && (
        <details>
          <summary>How to check a webhook's signature</summary>
          <div className="col" style={{ marginTop: 12 }}>
            <p className="mut">
              Make an HMAC-SHA256 of the X-Qore-Timestamp header, a dot and the raw body, using your signing secret.
              Compare it with X-Qore-Signature, and refuse a timestamp older than five minutes. A message can arrive
              twice; X-Qore-Delivery is the same both times.
            </p>
            <pre tabIndex={0}>{`import { createHmac, timingSafeEqual } from 'node:crypto';

function isFromQore(headers, rawBody, secret) {
  const time = headers['x-qore-timestamp'] ?? '';
  const sent = Buffer.from(headers['x-qore-signature'] ?? '');
  const good = Buffer.from('sha256=' +
    createHmac('sha256', secret).update(time + '.' + rawBody).digest('hex'));
  return sent.length === good.length && timingSafeEqual(sent, good)
    && Math.abs(Date.now() / 1000 - Number(time)) < 300;
}`}</pre>
          </div>
        </details>
      )}
    </div>
  );
}
