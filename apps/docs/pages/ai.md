---
title: AI
---

AI is optional. Each workspace connects its own service in Settings, AI. You need the Owner or Admin role.

QORE works with Claude, OpenAI, Gemini, and anything that accepts OpenAI's chat format, such as Ollama, OpenRouter or a
company gateway. For a model on your own network, list its host in `OUTBOUND_ALLOW`. See
[Configuration](./configuration.md).

## What it does

- Drafts test cases, and improves ones you have.
- Finds gaps and duplicates in a suite.
- Explains a failure.
- Summarises a run.

A person reviews every answer before it is saved.

## Where your text goes

Text goes only to the service you chose, and only when someone asks. Check that service's own terms for how long it keeps
text. QORE keeps answers for 7 days, and the usage log stays.
