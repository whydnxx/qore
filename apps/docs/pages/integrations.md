# Integrations

Set these up in Settings, Integrations. You need the Owner or Admin role.

## GitHub, GitLab and Jira

| Service | Address                                                  | Token                                                                                  |
| ------- | -------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| GitHub  | `https://api.github.com`, or a GitHub Enterprise address | A fine-grained token with Issues: Read and write                                       |
| GitLab  | `https://gitlab.com`, or your own server                 | A personal, group or project token with the `api` scope                                |
| Jira    | Your Atlassian site, or your Data Center server          | Cloud: an API token and the email of its account. Data Center: a personal access token |

Everyone who can log defects can link one to any issue the token can see, and then read that issue's title and status.
Give the token access only to the repositories or projects that the workspace may know about.

A service on a private network must be listed in `OUTBOUND_ALLOW`. See `.env.example`.

After connecting, choose under "Where defects go" which repository or Jira project takes a QORE project's defects.
There you can also choose what happens to the defect when its issue is closed or reopened. QORE asks for the status of
open issues about every 15 minutes, and of closed ones every 6 hours. "Check status" on a defect asks at once.

QORE fills in the summary, description, type and labels of a Jira issue. If the Jira project requires other fields,
Jira refuses the issue and QORE shows what it said.

## Slack and webhooks

An alert sends chosen events to one connection. Messages wait in the database until they are delivered. After a failure
QORE tries again after 30 seconds, 2 minutes, 10 minutes, 1 hour and 6 hours, and then marks the message as failed. The
delivery log shows every message, and can send one again.

A webhook gets a `POST` with this JSON:

```json
{
  "event": "run.finished",
  "at": "2026-01-31T09:30:00.000Z",
  "workspace": "Acme",
  "project": "SHOP",
  "actor": { "id": "…", "name": "Ana" },
  "summary": "finished run 12 Nightly",
  "url": "https://qore.example.com/w/acme/SHOP/runs/12",
  "data": { "number": 12, "name": "Nightly", "counts": { "passed": 40, "failed": 2 } }
}
```

| Header             | Value                                                                      |
| ------------------ | -------------------------------------------------------------------------- |
| `X-Qore-Event`     | The event. `ping` when someone checks the connection                       |
| `X-Qore-Delivery`  | An id that stays the same when a message is sent again                     |
| `X-Qore-Timestamp` | Seconds since 1970 when it was sent                                        |
| `X-Qore-Signature` | `sha256=` and the hex HMAC-SHA256 of the timestamp, a dot and the raw body |

"A case fails" arrives as `result.recorded`, with the results in `data`. Answer with a 2xx status within 10 seconds.
Answer 410 to stop the retries for a message.

## For other features

`gitConnection(env, connection)` in `apps/api/src/modules/integrations/index.ts` gives an `api` function for the GitHub or
GitLab API, with the address, token, redirects and error messages taken care of, and lists repositories and branches.
