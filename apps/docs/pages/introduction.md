---
title: Introduction
---

QORE is a test management platform. It keeps test cases and suites, plans, runs, results, defects and live reports, for
many workspaces on one server. You run it yourself: it is one Node process and one Postgres database.

## Start here

- [Install QORE](./install.md) with Docker, or with Node and Postgres.
- [Run your first test](./first-run.md), from a new workspace to a finished run.
- [Send automated results](./automation.md) from Playwright, Cypress, Mocha or anything that writes JUnit XML.

## Words QORE uses

| Word      | Meaning                                                                               |
| --------- | ------------------------------------------------------------------------------------- |
| Workspace | A team's own space. People, projects and API tokens belong to one workspace           |
| Project   | What you test. Its key, such as `SHOP`, starts the ID of each case, such as `SHOP-12` |
| Suite     | A folder of test cases                                                                |
| Plan      | A chosen set of cases to run together                                                 |
| Run       | One round of testing, with a result for each case                                     |
| Defect    | A problem someone found                                                               |

## Licence

QORE is free software under the GNU Affero General Public License, version 3 only, with one additional term: the
attribution "Powered by WYCA" stays visible. If you let people use a changed version over a network, the licence
says you must offer them its source code.
