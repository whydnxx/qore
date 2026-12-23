import { Plus, Table2, X } from 'lucide-react';
import type { CaseDraft } from '../../registry.tsx';
import { NO_PARAMETERS, combinations, type Parameters } from '@qore/shared/library';
import { Button, IconButton, Input, plural } from '../../ui/index.tsx';

const MAX_NAMES = 10,
  MAX_ROWS = 100;
/** Names written as {{name}} in the case, including inside its shared steps. */
function placeholders(d: CaseDraft) {
  const all = [
    d.title,
    d.preconditions,
    ...d.steps.flatMap((s) => [s, ...(s.steps ?? [])]).flatMap((s) => [s.action, s.expected]),
  ];
  const found = new Map<string, string>();
  for (const [, n] of all.join('\n').matchAll(/\{\{\s*([^{}\n]+?)\s*\}\}/g))
    if (!found.has(n.toLowerCase())) found.set(n.toLowerCase(), n);
  return found;
}

export function ParametersEditor({
  draft,
  onChange,
  error,
}: {
  draft: CaseDraft;
  onChange(p: Parameters): void;
  error?: string;
}) {
  const p = draft.parameters,
    has = new Set(p.names.map((n) => n.trim().toLowerCase())),
    missing = [...placeholders(draft)].filter(([k]) => !has.has(k)).map(([, n]) => n),
    unused = p.names.filter((n) => n.trim() && !placeholders(draft).has(n.trim().toLowerCase()));
  const addNames = (names: string[]) =>
    onChange({
      names: [...p.names, ...names].slice(0, MAX_NAMES),
      rows: (p.rows.length ? p.rows : [[]]).map((r) =>
        [...p.names.map((_, i) => r[i] ?? ''), ...names.map(() => '')].slice(0, MAX_NAMES),
      ),
    });
  const combined = combinations(p.rows, p.names.length);
  if (!p.names.length)
    return (
      <div className="col" style={{ gap: 6 }}>
        <div>
          <Button icon={Table2} onClick={() => addNames(missing.length ? missing : [''])}>
            Add parameters
          </Button>
        </div>
        <p className="hint">
          {missing.length
            ? `${missing.map((n) => `{{${n}}}`).join(', ')} ${missing.length === 1 ? 'has' : 'have'} no values yet.`
            : 'Run the same case with different data, such as a browser or a kind of user.'}
        </p>
      </div>
    );
  return (
    <section className="col" aria-label="Parameters">
      <div>
        <h3>Parameters</h3>
        <p className="hint">
          Write a name in the steps like {`{{${p.names[0].trim() || 'browser'}}}`}. A run gets this case once for each
          row.
        </p>
      </div>
      <div className="scroll">
        <table className="params">
          <thead>
            <tr>
              <th aria-label="Row" />
              {p.names.map((n, i) => (
                <th key={i}>
                  <span className="row" style={{ flexWrap: 'nowrap', gap: 2 }}>
                    <Input
                      aria-label={`Parameter ${i + 1} name`}
                      placeholder="Name"
                      value={n}
                      maxLength={60}
                      onChange={(e) => onChange({ ...p, names: p.names.with(i, e.target.value) })}
                    />
                    <IconButton
                      icon={X}
                      label={`Remove parameter ${n || i + 1}`}
                      onClick={() =>
                        onChange(
                          p.names.length === 1
                            ? NO_PARAMETERS
                            : { names: p.names.toSpliced(i, 1), rows: p.rows.map((r) => r.toSpliced(i, 1)) },
                        )
                      }
                    />
                  </span>
                </th>
              ))}
              <th>
                <IconButton
                  icon={Plus}
                  label="Add parameter"
                  disabled={p.names.length >= MAX_NAMES}
                  onClick={() => addNames([''])}
                />
              </th>
            </tr>
          </thead>
          <tbody>
            {p.rows.map((r, y) => (
              <tr key={y}>
                <td className="mut num">{y + 1}</td>
                {p.names.map((n, x) => (
                  <td key={x}>
                    <Input
                      aria-label={`${n || `Parameter ${x + 1}`}, row ${y + 1}`}
                      value={r[x] ?? ''}
                      maxLength={1000}
                      onChange={(e) => onChange({ ...p, rows: p.rows.with(y, r.with(x, e.target.value)) })}
                    />
                  </td>
                ))}
                <td>
                  <IconButton
                    icon={X}
                    label={`Remove row ${y + 1}`}
                    onClick={() => onChange({ ...p, rows: p.rows.toSpliced(y, 1) })}
                  />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {missing.length > 0 && p.names.length < MAX_NAMES && (
        <p className="hint row" style={{ gap: 4 }}>
          {missing.map((n) => `{{${n}}}`).join(', ')} {missing.length === 1 ? 'has' : 'have'} no values yet.
          <Button kind="quiet" onClick={() => addNames(missing)}>
            Add {missing.length === 1 ? 'it' : 'them'}
          </Button>
        </p>
      )}
      {!missing.length && unused.length > 0 && (
        <p className="hint">Not used in the case yet: {unused.map((n) => `{{${n}}}`).join(', ')}.</p>
      )}
      <div className="row">
        <Button
          icon={Plus}
          disabled={p.rows.length >= MAX_ROWS}
          onClick={() => onChange({ ...p, rows: [...p.rows, p.names.map(() => '')] })}
        >
          Add row
        </Button>
        {p.names.length > 1 && combined.length > p.rows.length && combined.length <= MAX_ROWS && (
          <Button onClick={() => onChange({ ...p, rows: combined })}>
            Fill in all {plural(combined.length, 'combination')}
          </Button>
        )}
      </div>
    </section>
  );
}
/** For people who can only read the case. */
export const ParametersTable = ({ value }: { value: Parameters }) =>
  value.names.length ? (
    <div className="col">
      <h3>Parameters</h3>
      <div className="scroll" tabIndex={0} role="region" aria-label="Parameters">
        <table>
          <thead>
            <tr>
              {value.names.map((n) => (
                <th key={n}>{n}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {value.rows.map((r, i) => (
              <tr key={i}>
                {r.map((v, k) => (
                  <td key={k}>{v}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  ) : null;
