---
title: Use the API
---

Everything the app does is in the API.

1. Make a token in Settings, API and CI. Give it the lowest role that is enough. It is shown only once.
2. Send it with each request:

```sh
curl https://qore.example.com/api/v1/projects -H "Authorization: Bearer $QORE_TOKEN"
```

A token belongs to one workspace. Replace `qore.example.com` with your own server's address.

The [API reference](/api) lists every endpoint. Your server describes its own version at `/api/v1/openapi.json`, and shows
it in Settings, API reference.
