---
title: Configuration
---

QORE reads its settings from environment variables. Put them in `.env`, then restart.

## Server

| Variable         | Default                 | What it does                                                                            |
| ---------------- | ----------------------- | --------------------------------------------------------------------------------------- |
| `DATABASE_URL`   | Required                | The Postgres connection. Its login must be able to create tables and, at first, a role  |
| `QORE_SECRET`    | Required                | Encrypts saved credentials. At least 32 characters. Make one: `openssl rand -base64 32` |
| `PUBLIC_URL`     | `http://localhost:8080` | The address people open, without a trailing slash                                       |
| `PORT`           | `8080`                  | The port                                                                                |
| `TRUST_PROXY`    | Empty                   | How many proxies stand in front of QORE, such as `1`                                    |
| `ALLOW_SIGNUP`   | `true`                  | `false` lets only invited people join                                                   |
| `SOURCE_URL`     | Empty                   | Where people can get the source of the version you run. The About page links to it      |
| `OUTBOUND_ALLOW` | Empty                   | Private hosts and ranges QORE may call, such as `gitlab.internal,10.20.0.0/16`          |

With Docker Compose, set `POSTGRES_PASSWORD` instead of `DATABASE_URL`. To change it later, see
[Change the database password](./maintenance.md#change-the-database-password).

QORE slows down sign-in after many wrong passwords from one address. Behind a proxy, everyone seems to have the proxy's
address until you set `TRUST_PROXY`. Set it to the real number of proxies: with a higher one, people can make up an address.

QORE refuses to call private addresses, so a shared server can't be used to reach its neighbours. If your GitLab, Jira or
AI model runs on your own network, list it in `OUTBOUND_ALLOW`.

## Attachments

| Variable               | Default       | What it does                                                   |
| ---------------------- | ------------- | -------------------------------------------------------------- |
| `FILES_DIR`            | `.data/files` | The folder that holds attachments. Docker keeps it in a volume |
| `FILES_MAX_MB`         | `25`          | The largest file people can attach, in MB                      |
| `FILES_TOTAL_MB`       | `5000`        | The most one workspace can keep in attachments, in MB          |
| `S3_BUCKET`            | Empty         | Set it to keep attachments in S3 instead of the folder         |
| `S3_REGION`            | `us-east-1`   | The bucket's region                                            |
| `S3_ENDPOINT`          | Empty         | For MinIO, R2, Ceph and others. Leave it empty for Amazon      |
| `S3_ACCESS_KEY_ID`     | Empty         | The access key                                                 |
| `S3_SECRET_ACCESS_KEY` | Empty         | Its secret                                                     |

Keep the bucket private. QORE reads the files itself and checks who is asking.

## Email

People see notifications in the app. To send them by email too, set both of these.

| Variable    | Default                   | What it does                                                                    |
| ----------- | ------------------------- | ------------------------------------------------------------------------------- |
| `SMTP_URL`  | Empty                     | Such as `smtp://user:password@smtp.example.com:587`, or `smtps://` for port 465 |
| `MAIL_FROM` | `QORE <qore@example.com>` | The sender                                                                      |

With email set up, new people first confirm their address through a link. Without it, the sign-up page tells anyone whether
an address already has an account, and an invitation link tells the person who sent it. `ALLOW_SIGNUP=false` closes the
first, but only email closes both.

Write special characters in the password as `%40` and so on. An admin can send a test email from Settings, Your
notifications.
