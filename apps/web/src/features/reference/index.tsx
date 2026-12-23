import { useState } from 'react';
import type { Feature } from '../../registry.tsx';
import { useGet } from '../../api.ts';
import './reference.css';
import { Input, Loading, plural, Tag } from '../../ui/index.tsx';

type Schema = Record<string, any>;
interface Operation {
  tags: string[];
  summary: string;
  description: string;
  parameters: { name: string; in: string; required: boolean; schema: Schema }[];
  requestBody?: { content: Record<string, { schema: Schema }> };
}
interface Spec {
  servers: { url: string }[];
  paths: Record<string, Record<string, Operation>>;
}
function type(s: Schema): string {
  if (s.enum) return s.enum.map((v: unknown) => JSON.stringify(v)).join(' or ');
  if (s.const !== undefined) return JSON.stringify(s.const);
  if (s.anyOf || s.oneOf) return [...new Set((s.anyOf ?? s.oneOf).map(type))].join(' or ');
  if (s.type === 'array') return `list of ${s.items ? type(s.items) : 'any'}`;
  if (s.type === 'object') return s.properties ? 'object' : 'map';
  return [s.type ?? 'any', s.format && `(${s.format})`].filter(Boolean).join(' ');
}
/** Fields one level down, and the ones inside them, as "steps.action". */
function fields(s: Schema, at = ''): { name: string; type: string; required: boolean }[] {
  const o = s.type === 'array' ? s.items : s;
  return Object.entries((o?.properties ?? {}) as Record<string, Schema>).flatMap(([k, v]) => {
    const inner = v.type === 'array' ? v.items : v;
    return [
      { name: at + k, type: type(v), required: (o.required ?? []).includes(k) },
      ...(inner?.properties ? fields(inner, `${at}${k}.`) : []),
    ];
  });
}
function Fields({ title, rows }: { title: string; rows: { name: string; type: string; required: boolean }[] }) {
  if (!rows.length) return null;
  return (
    <div className="col" style={{ gap: 4 }}>
      <h3>{title}</h3>
      <dl className="api-fields">
        {rows.map((r) => (
          <div key={r.name}>
            <dt>
              <code>{r.name}</code>
              {r.required && <span className="mut small"> required</span>}
            </dt>
            <dd className="mut">{r.type}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}
function Reference() {
  const spec = useGet<Spec>('/openapi.json').data,
    [q, setQ] = useState('');
  if (!spec) return <Loading />;
  const all = Object.entries(spec.paths).flatMap(([path, ops]) =>
    Object.entries(ops).map(([method, op]) => ({ path, method, op })),
  );
  const find = q.trim().toLowerCase(),
    shown = all.filter((x) => `${x.method} ${x.path} ${x.op.summary} ${x.op.tags}`.toLowerCase().includes(find)),
    tags = [...new Set(shown.map((x) => x.op.tags[0]))];
  return (
    <div className="col" style={{ gap: 28 }}>
      <section className="col">
        <h2>API reference</h2>
        <p className="mut">
          Send an API token with each request. The base address is <code>{spec.servers[0].url}</code>.
        </p>
        <pre
          tabIndex={0}
          aria-label="Example"
        >{`curl ${spec.servers[0].url}/projects \\\n  -H "Authorization: Bearer $QORE_TOKEN"`}</pre>
        <Input
          type="search"
          aria-label="Find an endpoint"
          placeholder="Find an endpoint"
          value={q}
          onChange={(e) => setQ(e.target.value)}
        />
        <p className="mut small">{plural(shown.length, 'endpoint')}</p>
      </section>
      {tags.map((t) => (
        <section key={t} className="col" style={{ gap: 4 }}>
          <h2>{t}</h2>
          <div className="list">
            {shown
              .filter((x) => x.op.tags[0] === t)
              .map(({ path, method, op }) => {
                const body = op.requestBody && Object.entries(op.requestBody.content)[0];
                return (
                  <details key={method + path} className="api-op">
                    <summary>
                      <Tag tone={method === 'get' ? 'tint' : method === 'delete' ? 'bad' : 'good'}>
                        {method.toUpperCase()}
                      </Tag>
                      <span className="grow">
                        <strong>{op.summary}</strong>
                        <code className="mut">{path}</code>
                      </span>
                    </summary>
                    <div className="col" style={{ gap: 16 }}>
                      <p className="mut">{op.description}</p>
                      {(['path', 'query'] as const).map((where) => (
                        <Fields
                          key={where}
                          title={where === 'path' ? 'In the address' : 'After the question mark'}
                          rows={op.parameters
                            .filter((p) => p.in === where)
                            .map((p) => ({ name: p.name, type: type(p.schema), required: p.required }))}
                        />
                      ))}
                      {body &&
                        (body[0] === 'application/json' ? (
                          <Fields title="JSON body" rows={fields(body[1].schema)} />
                        ) : (
                          <p>
                            Send the file as <code>{body[0]}</code>.
                          </p>
                        ))}
                    </div>
                  </details>
                );
              })}
          </div>
        </section>
      ))}
      {!shown.length && <p className="mut">No endpoint matches.</p>}
    </div>
  );
}
export const reference: Feature = {
  name: 'reference',
  settings: [{ path: 'reference', label: 'API reference', component: Reference }],
};
