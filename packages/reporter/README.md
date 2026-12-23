# QORE reporter

Sends Playwright and Cypress results to QORE while the tests are still running. If you only need the results at the
end, you don't need this: send the runner's own report instead (see "Without this package").

This package is not on npm yet. Copy this folder into your repository, then `npm install ./qore-reporter`.

Set these where the tests run. `QORE_TOKEN` is an API token with the Tester role, so keep it in your CI's secrets.

| Variable              | What it does                                                              |
| --------------------- | ------------------------------------------------------------------------- |
| `QORE_URL`            | The address of QORE                                                       |
| `QORE_TOKEN`          | An API token                                                              |
| `QORE_PROJECT`        | The project's key, such as `SHOP`                                         |
| `QORE_RUN`            | The number of an open run to add to. Without it, a new run starts         |
| `QORE_RUN_NAME`       | A name for the new run                                                    |
| `QORE_ENVIRONMENT`    | Such as `staging`                                                         |
| `QORE_CREATE_MISSING` | `true` creates a case for each test that has none                         |
| `QORE_FINISH`         | `true` or `false`. A run this reporter started finishes unless you say so |

If QORE can't be reached, the reporter says so and the tests carry on.

## Playwright

```ts
// playwright.config.ts
export default defineConfig({
  reporter: [['list'], ['qore-reporter/playwright']],
});
```

## Cypress

```ts
// cypress.config.ts
import { qore } from 'qore-reporter/cypress';

export default defineConfig({
  e2e: {
    setupNodeEvents(on) {
      qore(on);
    },
  },
});
```

Results are sent after each spec, and only by `cypress run`. Cypress keeps one handler per event. If you already handle
`before:run`, `after:spec` or `after:run`, call the ones that `qore(on)` returns from yours.

## Which case a test belongs to

1. A case ID in the title, a tag or an annotation: `test('SHOP-12 pays by card')`, `{ tag: '@SHOP-12' }` or
   `{ annotation: { type: 'qore', description: 'SHOP-12' } }`. Several IDs are fine. Cypress has only the title.
2. Otherwise, the automated test name saved on a case.
3. Otherwise the test waits under Automation, Tests to match, where someone links it or creates a case.

## Shards

Start one run first, and give every shard its number in `QORE_RUN`. Finish it when all of them are done:

```sh
curl -X POST "$QORE_URL/api/v1/projects/SHOP/automation/runs" \
  -H "Authorization: Bearer $QORE_TOKEN" -H "content-type: application/json" -d '{"name":"Nightly"}'
curl -X POST "$QORE_URL/api/v1/projects/SHOP/runs/$QORE_RUN/automation/finish" -H "Authorization: Bearer $QORE_TOKEN"
```

## Without this package

```sh
npx playwright test --reporter=json > report.json
curl -f "$QORE_URL/api/v1/projects/SHOP/import/report" -H "Authorization: Bearer $QORE_TOKEN" -F "file=@report.json"
```

## Licence

Part of QORE, under the same terms: [AGPL-3.0](../../LICENSE) with an [additional term](../../ADDITIONAL-TERMS.md).
Powered by WYCA.
