---
title: Backups and updates
---

## Back up

Back up these three together:

- The database, with `pg_dump`.
- Attachments: the `files` volume with Docker, the `FILES_DIR` folder without it, or your S3 bucket.
- `QORE_SECRET`. Without it, a restored database can't read its saved credentials.

With Docker, this saves the database:

```sh
docker compose exec -T db pg_dump -U qore qore > qore.sql
```

## Update

New versions change the database by themselves when they start. Back up first, then:

```sh
docker compose pull
docker compose up -d
```

If you run it from the source, get the new source and run `docker compose up -d --build` instead.

Without Docker, run `bun install` and `bun run build`, then start it again.

If you ran a version that used Node without Docker, install [Bun](https://bun.com) first, and write each `$` in `.env` as
`\$`. Bun reads `$word` as a variable, so an unescaped password or `QORE_SECRET` would change.

## Reset a password

If someone forgets their password and the server sends no email, make them a link:

```sh
docker compose exec qore bun apps/api/src/reset-password.ts person@example.com
```

It works once, for an hour.

## Change the database password

With Docker, Postgres reads `POSTGRES_PASSWORD` only when it creates its volume. If you change it in `.env` later, QORE stops
with `password authentication failed for user "qore"`. Give the database the new password too:

```sh
docker compose up -d db
docker compose exec -T db psql -U qore -d qore <<'SQL'
\getenv pw POSTGRES_PASSWORD
alter role qore password :'pw';
SQL
docker compose up -d
```

This keeps your data.
