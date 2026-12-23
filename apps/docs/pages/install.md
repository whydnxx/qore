---
title: Install
---

## With Docker

You need Docker with Compose, and not the source. In an empty folder, run:

```sh
curl -fO https://raw.githubusercontent.com/whydnxx/qore/main/deploy/compose.yaml
printf 'POSTGRES_PASSWORD=%s\nQORE_SECRET=%s\n' "$(openssl rand -hex 16)" "$(openssl rand -base64 32)" > .env
docker compose up -d
```

Open http://localhost:8080 and create a workspace. Any other [setting](./configuration.md) also goes in `.env`.

Make `.env` only once, and keep `QORE_SECRET` somewhere safe. Without it, saved credentials can't be read again.

## With Docker, from the source

In a copy of QORE's source, run:

```sh
cat > .env <<EOF
POSTGRES_PASSWORD=$(openssl rand -hex 16)
QORE_SECRET=$(openssl rand -base64 32)
EOF
docker compose up -d
```

Open http://localhost:8080 and create a workspace.

## Without Docker

You need [Bun](https://bun.com) 1.4.5 or newer and Postgres 15 or newer.

```sh
bun install
cp .env.example .env    # set DATABASE_URL and QORE_SECRET
bun run build
bun run start
```

Open http://localhost:8080 and create a workspace.

To try things with sample data, run `bun run seed` on an empty database. The accounts it makes share a known password, so
never use it on a server that others can reach.

## Before you put it on the internet

1. Set `PUBLIC_URL` to its https address.
2. Put a proxy that handles TLS in front of it, and set `TRUST_PROXY=1`.
3. Set `ALLOW_SIGNUP=false` once your team is in, so only invited people can join.
4. [Set up backups](./maintenance.md).
