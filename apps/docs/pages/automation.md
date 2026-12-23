---
title: Automated tests
---

QORE takes results from Playwright, Cypress and Mocha (JSON), and from anything that writes JUnit XML. It never runs test
scripts on its own server.

The Automation page in a project has a complete example for your setup, under Set up.

## Send a report

1. Make an API token with the Tester role in Settings, API and CI.
2. Save it in your CI's secrets as `QORE_TOKEN`.
3. Send the report after the tests, even when some failed. For Playwright:

```sh
PLAYWRIGHT_JSON_OUTPUT_FILE=report.json npx playwright test --reporter=line,json
curl --fail-with-body "https://qore.example.com/api/v1/projects/SHOP/import/report" \
  -H "Authorization: Bearer $QORE_TOKEN" \
  -F "file=@report.json" -F "finish=true"
```

This starts a new run. To add to one that is open, also send its number: `-F "runNumber=12"`.

To see results while the tests are still running, use [the reporter](./reporter.md).

## Match tests to cases

Put the case's ID in the title, such as `SHOP-12 pays by card`. Playwright tests can carry it as a tag instead:
`@SHOP-12`.

Tests without an ID are matched by name. The first time, they wait in Automation, Tests to match, where someone links each
one or creates a case for it.

## Start tests from QORE

QORE can start a GitHub Actions workflow or a GitLab pipeline and follow it. Connect GitHub or GitLab in Settings,
Integrations, then add the pipeline in Automation, Pipelines. QORE passes the run's number in the `qore_run` input, so the
results come back to the same run.
