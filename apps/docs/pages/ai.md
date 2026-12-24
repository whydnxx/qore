---
title: AI
---

AI is optional. Each workspace connects its own service in Settings, AI. You need the Owner or Admin role.

QORE works with Claude, OpenAI, Gemini, DeepSeek, Qwen, OpenRouter, and anything that accepts OpenAI's chat format, such as
Ollama, Mistral or a company gateway. For a model on your own network, list its host in `OUTBOUND_ALLOW`. See
[Configuration](./configuration.md).

A Qwen key works only in the region it was made in. The form starts with the address for Singapore. For another region,
copy the OpenAI-compatible address from Alibaba Cloud Model Studio.

## What it does

- Drafts test cases, and improves ones you have.
- Finds gaps and duplicates in a suite.
- Explains a failure.
- Summarises a run.

A person reviews every answer before it is saved.

## Where your text goes

Text goes only to the service you chose, and only when someone asks. Check that service's own terms for how long it keeps
text. OpenRouter passes text on to the company that runs the model, and its privacy settings decide which companies
may be used. QORE keeps answers for 7 days, and the usage log stays.
