import { draft, isObject, list, type Parsed, plain, readParameters } from './draft.ts';

export function qoreJson(doc: any): Omit<Parsed, 'columns' | 'format'> {
  return {
    suites: list(doc.suites).map((s) => list(s).map(String)),
    warnings: [],
    drafts: list(doc.cases)
      .filter(isObject)
      .map((k) =>
        draft({
          ...Object.fromEntries(
            [
              'title',
              'description',
              'preconditions',
              'priority',
              'severity',
              'type',
              'method',
              'status',
              'automationId',
            ].map((f) => [f, plain(k[f])]),
          ),
          suite: list(k.suite).map(String),
          tags: list(k.tags).map(String),
          parameters: readParameters(k.parameters),
          custom: isObject(k.custom) ? Object.entries(k.custom) : [],
          steps: list(k.steps)
            .filter(isObject)
            .map((s) => ({
              action: plain(s.action),
              expected: plain(s.expected),
              ...(s.shared && {
                sharedTitle: plain(s.shared),
                steps: list(s.steps)
                  .filter(isObject)
                  .map((x) => ({ action: plain(x.action), expected: plain(x.expected) })),
              }),
            })),
        }),
      ),
  };
}
