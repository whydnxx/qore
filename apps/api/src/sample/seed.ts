import type { App } from '../app.ts';
import type { Database } from '../db/database.ts';
import { randomToken, sha256 } from '../crypto.ts';
import { createWorkspace } from '../auth.ts';
import { SAMPLE } from './sample.ts';

const WORD = { p: 'passed', f: 'failed', b: 'blocked', s: 'skipped' } as const;
export const PEOPLE = [
  ['Maya Chen', 'owner'],
  ['Lena Ortiz', 'lead'],
  ['Dito Prasetya', 'tester'],
  ['Sam Okafor', 'tester'],
] as const;

/** Fills an empty database with a believable team, going through the API wherever it can. Returns a session token per person. */
export async function seedSample(app: App, db: Database): Promise<{ slug: string; tokens: Record<string, string> }> {
  const tokens: Record<string, string> = {},
    ids: Record<string, string> = {};
  let slug = '',
    ws = '';
  await db.tx(async (sql) => {
    for (const [name, role] of PEOPLE) {
      const [u] = await sql(`insert into users (email, name, password_hash) values ($1, $2, 'none') returning id`, [
        `${name.split(' ')[0].toLowerCase()}@example.com`,
        name,
      ]);
      ids[name] = u.id;
      tokens[name] = randomToken();
      await sql(`insert into sessions (token_hash, user_id, expires_at) values ($1, $2, now() + interval '1 year')`, [
        await sha256(tokens[name]),
        u.id,
      ]);
      if (role === 'owner') ({ id: ws, slug } = await createWorkspace(sql, u.id, 'Meridian'));
      else await sql(`insert into members (workspace_id, user_id, role) values ($1, $2, $3)`, [ws, u.id, role]);
    }
  });
  const as = (name: string) => async (method: string, path: string, body?: unknown) => {
    const r = await app.request(`/api/v1${path}`, {
      method,
      headers: {
        authorization: `Bearer ${tokens[name]}`,
        'x-qore-workspace': slug,
        'content-type': 'application/json',
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    const d = r.status === 204 ? undefined : ((await r.json()) as any);
    if (!r.ok) throw new Error(`${method} ${path}: ${JSON.stringify(d)}`);
    return d;
  };
  const maya = as('Maya Chen'),
    lena = as('Lena Ortiz'),
    dito = as('Dito Prasetya'),
    sam = as('Sam Okafor');
  await maya('POST', '/projects', {
    name: 'Storefront',
    key: 'SHOP',
    description: 'The online shop, from search to delivery.',
  });
  const signIn = await lena('POST', '/projects/SHOP/shared-steps', {
    title: 'Sign in as a test shopper',
    steps: [
      { action: 'Open the sign-in page', expected: 'The page asks for an email and a password' },
      {
        action: 'Sign in with the test shopper account',
        expected: "The shop opens with the shopper's name at the top",
      },
    ],
  });
  const device = await maya('POST', '/custom-fields', {
    name: 'Device',
    type: 'choice',
    options: [{ label: 'Any' }, { label: 'Phone' }, { label: 'Desktop' }],
    hint: 'Where the case has to be tested',
  });
  const cases: { id: string; number: number; r: string; suite: string; title: string; automated: boolean }[] = [];
  for (const s of SAMPLE) {
    const suite = await lena('POST', '/projects/SHOP/suites', { name: s.suite });
    for (const [i, c] of s.cases.entries()) {
      const [title, action, expected] = Array.isArray(c)
        ? c
        : [c, `Do this: ${c.charAt(0).toLowerCase()}${c.slice(1)}`, 'It works, and the page confirms it'];
      const automated = i % 2 === 0;
      const k = await lena('POST', '/projects/SHOP/cases', {
        title,
        suiteId: suite.id,
        status: 'ready',
        preconditions: i === 0 ? 'Signed in as a shopper with one saved card.' : '',
        steps: [
          s.suite === 'Orders' && i < 4
            ? { shared: signIn.id }
            : { action: `Open ${s.suite} as a test shopper`, expected: 'The page loads with no errors' },
          { action, expected },
        ],
        priority: s.suite === 'Checkout' && i < 6 ? 'high' : i % 5 === 4 ? 'low' : 'medium',
        severity: s.suite === 'Checkout' ? 'critical' : 'major',
        method: automated ? 'automated' : 'manual',
        automationId: automated ? `${s.suite.toLowerCase()}.spec.ts > ${title}` : null,
        tags: s.suite === 'Checkout' ? ['payments'] : [],
        custom: { [device.id]: device.options[i % 3].id },
      });
      cases.push({ id: k.id, number: k.number, r: s.results[i], suite: s.suite, title, automated });
    }
  }
  const plan = await maya('POST', '/projects/SHOP/plans', {
    name: 'Release regression',
    description: 'Everything, before each release.',
    caseIds: cases.map((c) => c.id),
  });
  const smoke =
    (await dito('GET', '/me')) &&
    (await lena('POST', '/projects/SHOP/plans', {
      name: 'Checkout smoke',
      description: 'Ten minutes, after every deploy.',
      caseIds: cases
        .filter((c) => c.suite === 'Checkout')
        .slice(0, 10)
        .map((c) => c.id),
    }));
  // Earlier runs, so trends and histories have something to show. The same few cases fail more often than the rest.
  const shaky = new Set([4, 36, 12]);
  const record = (who: typeof maya, run: number, list: { number: number; status: string; comment?: string }[]) =>
    who('POST', `/projects/SHOP/runs/${run}/results`, {
      results: list.map((l) => ({ case: l.number, status: l.status, comment: l.comment })),
    });
  for (let n = 0; n < 6; n++) {
    const full = n % 3 !== 1,
      run = await maya('POST', '/projects/SHOP/runs', {
        name: full ? `Release 4.${n < 3 ? 0 : 1}${n % 3 ? ' retest' : ' regression'}` : 'Checkout smoke',
        environment: 'staging',
        planId: full ? plan.id : smoke.id,
      });
    const inRun = full ? cases : cases.filter((c) => c.suite === 'Checkout').slice(0, 10);
    const results = inRun.map((c) => ({
      ...c,
      status:
        shaky.has(c.number) && (c.number + n) % 3 !== 0
          ? 'failed'
          : (c.number * 7 + n * 13) % (17 + n * 6) === 0
            ? 'failed'
            : (c.number + n) % 41 === 0
              ? 'skipped'
              : 'passed',
    }));
    await record(
      dito,
      run.number,
      results.filter((c) => !c.automated),
    );
    await maya('POST', `/projects/SHOP/runs/${run.number}/automation/results`, {
      results: [
        ...results
          .filter((c) => c.automated)
          .map((c) => ({
            title: c.title,
            file: `${c.suite.toLowerCase()}.spec.ts`,
            status: c.status,
            message: c.status === 'failed' ? 'Error: expect(received).toBeVisible()' : '',
            durationMs: 900 + ((c.number * 731 + n * 97) % 9000),
            flaky: c.status === 'passed' && c.number === 7 && n > 2,
          })),
        // Written by developers and not linked to a case yet.
        ...(n === 5
          ? [
              ['Gift card balance shows at checkout', 'checkout.spec.ts', 'passed'],
              ['Gift card and discount code together', 'checkout.spec.ts', 'failed'],
              ['Wish list survives sign out', 'account.spec.ts', 'passed'],
            ].map(([title, file, status]) => ({ title, file, status, durationMs: 2100 }))
          : []),
      ],
    });
    await maya('PATCH', `/projects/SHOP/runs/${run.number}`, { status: 'finished' });
  }
  const run = await maya('POST', '/projects/SHOP/runs', {
    name: 'Release 4.2 regression',
    environment: 'staging',
    planId: plan.id,
  });
  const now = cases.filter((c) => c.r !== 'u');
  for (const [who, list] of [
    [dito, now.filter((c) => c.suite !== 'Checkout')],
    [maya, now.filter((c) => c.suite === 'Checkout')],
  ] as const)
    for (const c of list)
      await record(who, run.number, [
        {
          number: c.number,
          status: WORD[c.r as 'p'],
          comment:
            c.r === 'f'
              ? 'Does not match the expected result. Seen twice on staging.'
              : c.r === 'b'
                ? 'The test payment service is down.'
                : undefined,
        },
      ]);
  await maya('POST', `/projects/SHOP/runs/${run.number}/assign`, {
    cases: cases.filter((c) => c.suite === 'Orders').map((c) => c.number),
    assigneeId: ids['Dito Prasetya'],
  });
  const bugs = [
    ['Quantity resets after sign in', 17, 'major', 'Sam Okafor', ['in_progress', 'fixed', 'closed']],
    ['Card number shown in full', 4, 'critical', 'Dito Prasetya', ['in_progress', 'fixed', 'closed']],
    ['Decline reason missing for expired cards', 4, 'critical', 'Sam Okafor', ['confirmed', 'in_progress']],
    ['Expired code still lowers the total', 9, 'major', 'Sam Okafor', []],
    ['Delivery date not updated after address change', 12, 'major', 'Dito Prasetya', ['confirmed']],
    ['Misspelt search returns nothing', 36, 'minor', null, []],
    ['Receipt email sent twice', 1, 'minor', 'Dito Prasetya', ['in_progress', 'fixed']],
  ] as const;
  for (const [title, number, severity, who, path] of bugs) {
    const d = await sam('POST', '/projects/SHOP/defects', {
      title,
      caseNumber: number,
      runNumber: (path.at(-1) as string) === 'closed' ? 4 : run.number,
      severity,
      assigneeId: who ? ids[who] : null,
      description: 'Seen on staging with a test shopper. It should match the expected result in the test case.',
    });
    for (const status of path) await sam('PATCH', `/projects/SHOP/defects/${d.number}`, { status });
  }
  // Changed after the runs, so it counts from the next one.
  await lena('PATCH', '/projects/SHOP/cases/2', {
    title: 'Pay with a new {{card}} card',
    parameters: { names: ['card'], rows: [['Visa'], ['Mastercard'], ['American Express']] },
  });
  await lena('POST', '/projects/SHOP/comments/case/1', { body: 'Should this also cover the text message receipt?' });
  await dito('POST', `/projects/SHOP/comments/run/${run.number}`, { body: 'I will take Orders this afternoon.' });
  // Only the clock is faked: spread the finished runs over the past weeks.
  await db.tx(async (sql) => {
    for (const [t, cols] of [
      ['runs', ['created_at', 'finished_at']],
      ['results', ['created_at']],
      ['run_cases', ['tested_at']],
    ] as const)
      for (const c of cols)
        await sql(
          `update ${t} x set ${c} = x.${c} - (7 - r.number) * interval '4 days' from runs r where r.id = ${t === 'runs' ? 'x.id' : 'x.run_id'} and r.number < 7`,
        );
    await sql(
      `delete from activity where id not in (select id from activity order by id desc limit 14) and data->>'status' is distinct from 'closed'`,
    );
    await sql(
      `update activity a set created_at = now() - (select count(*) from activity b where b.id > a.id) * interval '11 minutes'`,
    );
    await sql(`update defects set created_at = now() - (22 - number * 3) * interval '1 day'`);
    await sql(
      `update activity set created_at = now() - (14 - subject_ref::int * 3) * interval '1 day' where data->>'status' = 'closed'`,
    );
  });
  return { slug, tokens };
}
