import { type Step } from '@qore/shared/types';

export const Steps = ({ steps }: { steps: Step[] }) =>
  steps.length ? (
    <ol className="steps">
      {steps.map((s, i) => (
        <li key={i}>
          <i>{i + 1}</i>
          <div>
            <span className="pre">{s.shared ? <strong>{s.action}</strong> : s.action}</span>
            {s.expected && <span className="mut pre">{s.expected}</span>}
            {s.steps && (
              <ol className="inner">
                {s.steps.map((x, n) => (
                  <li key={n}>
                    <div>
                      <span className="pre">{x.action}</span>
                      {x.expected && <span className="mut pre">{x.expected}</span>}
                    </div>
                  </li>
                ))}
              </ol>
            )}
          </div>
        </li>
      ))}
    </ol>
  ) : (
    <p className="mut">No steps yet.</p>
  );
