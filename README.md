# QORE by WYCA

[![CI](https://github.com/whydnxx/qore/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/whydnxx/qore/actions/workflows/ci.yml)
[![Version](https://img.shields.io/github/v/tag/whydnxx/qore?label=version&sort=semver)](https://github.com/whydnxx/qore/tags)
[![Docker image](https://img.shields.io/badge/image-ghcr.io-2496ed?logo=docker&logoColor=white)](https://github.com/whydnxx/qore/pkgs/container/qore)
[![Documentation](https://github.com/whydnxx/qore/actions/workflows/docs.yml/badge.svg?branch=main)](https://whydnxx.github.io/qore/)
[![Licence: AGPL-3.0](https://img.shields.io/badge/licence-AGPL--3.0-0b5d66)](LICENSE)

A test management platform: test cases and suites, plans, runs, results, defects and live reports, for many
workspaces on one server.

QORE is one Bun process and one Postgres database. The server is TypeScript that Bun runs directly, and the web app
is React, built with Vite.

## Run it with Docker

Without the source, use [deploy/compose.yaml](deploy/compose.yaml): put it in an empty folder and follow the lines at its top.
From the source:

```sh
cat > .env <<EOF
POSTGRES_PASSWORD=$(openssl rand -hex 16)
QORE_SECRET=$(openssl rand -base64 32)
EOF
docker compose up -d
```

Open http://localhost:8080 and create a workspace. Before you put it on the internet, set `PUBLIC_URL` to its https
address, put a proxy that handles TLS in front of it, set `TRUST_PROXY=1`, and set `ALLOW_SIGNUP=false` once your team is in. Keep
`QORE_SECRET` somewhere safe: without it, saved credentials can't be read again. Back up the database with `pg_dump`, and the
`files` volume, which holds attachments.

If someone forgets their password and the server sends no email, make them a link:
`docker compose exec qore bun apps/api/src/reset-password.ts person@example.com`.

New versions change the database by themselves when they start.

## Run it without Docker

You need [Bun](https://bun.com) 1.4.5 or newer and Postgres 15 or newer.

```sh
bun install
cp .env.example .env    # set DATABASE_URL and QORE_SECRET
bun run build
bun run start
```

Open http://localhost:8080 and create a workspace. `bun run seed` adds a sample workspace to try things in. Do not run
it on a database you care about.

For development, run `bun run server` and `bun run dev` in two terminals, and open the address that Vite prints.

## Files and email

Attachments are kept in `.data/files`. Put that folder on a disk that lasts, and back it up with the database. To use
Amazon S3 or a server that speaks its API instead, set the `S3_` values in `.env`.

People see notifications in the app. Set `SMTP_URL` and `MAIL_FROM` to also send them by email. An admin can send a test
email from Settings, Your notifications.

## Check it

```sh
bun run check    # types
bun run test     # server tests, on an in-memory Postgres
bun run build && bun run e2e    # the built app in Chrome
```

Set `TEST_DATABASE_URL` to run the server tests on a real Postgres. Set `CHROME_PATH` if Chrome is in an unusual place.

## AI

Each workspace connects its own AI service in Settings, AI: Claude, OpenAI, Gemini, DeepSeek, Qwen, OpenRouter, or anything that
accepts OpenAI's chat format, such as Ollama, Mistral or a company gateway. QORE then drafts and improves test cases, finds gaps and
duplicates, explains failures and summarises runs. A person reviews every answer before it is saved.

Text goes only to the chosen service, and only when someone asks. Check that service's own terms for how long it keeps
text. For a model on your own network, list its host in `OUTBOUND_ALLOW`. Answers are kept for 7 days, and the usage log
stays.

## API

Everything the app does is in the API. `/api/v1/openapi.json` describes it, and the same reference is in the
app under Settings. Both are built from the definitions the server checks requests with. Make a token in Settings, API
and CI.

## Automated tests

QORE takes results from Playwright, Cypress and Mocha (JSON), and from anything that writes JUnit XML. It can also start
a GitHub Actions workflow or GitLab pipeline and follow it. It never runs test scripts on its own server. The Automation
page in a project has an example for your setup. [packages/reporter](packages/reporter) sends results while tests run.

The full documentation is at https://whydnxx.github.io/qore/. Its pages are in [apps/docs/pages](apps/docs/pages).

Read [CONTRIBUTING.md](CONTRIBUTING.md) before changing the code.

Found a security problem? Report it privately, as [SECURITY.md](SECURITY.md) describes.

## Licence

Copyright (C) 2026 WYCA and QORE contributors.

QORE is free software: anyone may use, change and share it under the [GNU Affero General Public License, version 3
only](LICENSE), with one [additional term](ADDITIONAL-TERMS.md): the attribution "Powered by WYCA" stays visible.
It comes without any warranty. The name and logo have [their own rules](TRADEMARKS.md).

If you let people use a changed version over a network, the licence says you must offer them its source code. Set
`SOURCE_URL` to where it is, and the About page links to it.
