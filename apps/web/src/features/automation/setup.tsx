import { useState } from 'react';
import { Link } from 'wouter';
import { useProject, useWorkspace } from '../../context.tsx';
import { RUN_INPUT } from '@qore/shared/automation';
import { Button, Field, Select, useToast } from '../../ui/index.tsx';

const RUNNERS = {
  playwright: {
    label: 'Playwright',
    file: 'report.json',
    test: 'npx playwright test --reporter=line,json',
    env: ['PLAYWRIGHT_JSON_OUTPUT_FILE', 'report.json'],
    before: 'npx playwright install --with-deps',
  },
  cypress: {
    label: 'Cypress',
    image: 'cypress/browsers:latest',
    file: 'report.json',
    test: `node -e "require('cypress').run().then((r) => { require('fs').writeFileSync('report.json', JSON.stringify(r)); process.exit(r.failures || r.totalFailed ? 1 : 0) })"`,
  },
  junit: { label: 'Anything that writes JUnit XML', file: 'report.xml', test: 'npm test' },
} as const;
type Runner = {
  label: string;
  file: string;
  test: string;
  env?: readonly [string, string];
  before?: string;
  image?: string;
};

const upload = (origin: string, key: string, file: string) => [
  `curl --fail-with-body "${origin}/api/v1/projects/${key}/import/report" \\`,
  `  -H "Authorization: Bearer $QORE_TOKEN" \\`,
  `  -F "file=@${file}" -F "runNumber=$QORE_RUN" -F "finish=true"`,
];
const pad = (n: number, lines: string[]) => lines.map((l) => ' '.repeat(n) + l);
function github(origin: string, key: string, r: Runner) {
  return [
    'name: End-to-end tests',
    'on:',
    '  workflow_dispatch:',
    '    inputs:',
    `      ${RUN_INPUT}:`,
    '        description: Run number in QORE',
    '        required: false',
    'jobs:',
    '  test:',
    '    runs-on: ubuntu-latest',
    '    steps:',
    '      - uses: actions/checkout@v7',
    '      - uses: actions/setup-node@v7',
    '      - run: npm ci',
    ...(r.before ? [`      - run: ${r.before}`] : []),
    '      - run: |',
    `          ${r.test}`,
    ...(r.env ? ['        env:', `          ${r.env[0]}: ${r.env[1]}`] : []),
    '      - name: Send results to QORE',
    '        if: ${{ !cancelled() }}',
    '        env:',
    '          QORE_TOKEN: ${{ secrets.QORE_TOKEN }}',
    `          QORE_RUN: \${{ inputs.${RUN_INPUT} }}`,
    '        run: |',
    ...pad(10, upload(origin, key, r.file)),
  ].join('\n');
}
function gitlab(origin: string, key: string, r: Runner) {
  return [
    'e2e:',
    `  image: ${r.image ?? 'node:22'}`,
    '  rules:',
    `    - if: $${RUN_INPUT}`,
    '  variables:',
    `    QORE_RUN: $${RUN_INPUT}`,
    ...(r.env ? [`    ${r.env[0]}: ${r.env[1]}`] : []),
    '  script:',
    '    - npm ci',
    ...(r.before ? [`    - ${r.before}`] : []),
    '    - |',
    `      ${r.test}`,
    '  after_script:',
    '    - |',
    ...pad(6, upload(origin, key, r.file)),
  ].join('\n');
}

export function Setup() {
  const { key } = useProject(),
    { base, can } = useWorkspace(),
    { notify } = useToast(),
    [runner, setRunner] = useState<keyof typeof RUNNERS>('playwright'),
    [where, setWhere] = useState('github');
  const r: Runner = RUNNERS[runner],
    code =
      where === 'github'
        ? github(location.origin, key, r)
        : where === 'gitlab'
          ? gitlab(location.origin, key, r)
          : [r.env ? `${r.env[0]}=${r.env[1]} ${r.test}` : r.test, ...upload(location.origin, key, r.file)].join('\n');
  return (
    <div className="col" style={{ gap: 28, maxWidth: 860 }}>
      <section className="col">
        <h2>1. Give your CI a token</h2>
        <p>
          {can('integrations:write') ? (
            <>
              Make one with the Tester role in <Link href={`${base}/settings/api`}>Settings, API and CI</Link>.
            </>
          ) : (
            'Ask an admin for an API token with the Tester role.'
          )}{' '}
          Save it in your CI's secrets as <code>QORE_TOKEN</code>.
        </p>
      </section>
      <section className="col">
        <h2>2. Send results</h2>
        <div className="two">
          <Field label="Tests">
            <Select
              value={runner}
              onChange={(e) => setRunner(e.target.value as keyof typeof RUNNERS)}
              options={Object.entries(RUNNERS).map(([value, x]) => ({ value, label: x.label }))}
            />
          </Field>
          <Field label="Where they run">
            <Select
              value={where}
              onChange={(e) => setWhere(e.target.value)}
              options={[
                { value: 'github', label: 'GitHub Actions' },
                { value: 'gitlab', label: 'GitLab' },
                { value: 'shell', label: 'Anywhere else' },
              ]}
            />
          </Field>
        </div>
        <pre tabIndex={0} aria-label="Example">
          {code}
        </pre>
        <div className="row">
          <Button
            onClick={() =>
              navigator.clipboard.writeText(code).then(
                () => notify('Copied'),
                () => notify('Select the text and copy it instead'),
              )
            }
          >
            Copy
          </Button>
          <span className="mut small">
            {where === 'github'
              ? 'Save it in .github/workflows, then add it under Pipelines.'
              : where === 'gitlab'
                ? 'Add it to .gitlab-ci.yml. This job runs only when QORE starts it.'
                : 'Leave QORE_RUN empty to start a new run each time.'}
          </span>
        </div>
      </section>
      <section className="col">
        <h2>3. Say which case a test belongs to</h2>
        <p>
          Put the case's ID in the title, such as <code>{key}-12 pays by card</code>. Playwright tests can carry it as a
          tag instead: <code>@{key}-12</code>.
        </p>
        <p>
          Tests without an ID are matched by name. The first time, they wait under Tests to match, where someone links
          each one or creates a case for it.
        </p>
      </section>
      <section className="col">
        <h2>See results while tests run</h2>
        <p>
          The reporters for Playwright and Cypress send each result as it happens. They are in{' '}
          <code>packages/reporter</code> in QORE's source, with instructions, and are not on npm yet.
        </p>
      </section>
    </div>
  );
}
