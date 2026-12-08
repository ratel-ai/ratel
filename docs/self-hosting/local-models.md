# Local and offline models

What a self-hosted install does with no cloud model key, and with a model server you run yourself
(Ollama, llama.cpp, LiteLLM or any chat completions server). Every setting named here is in the
[settings reference](../settings.md).

## With no model key

Nothing is sent to a model provider. Every page works on your own data:

- Names of workflows, intents and topics are built from the data, not written by a model.
- The Playground's embeddings use a local hashing vectorizer (`local-hash-256`). It is labelled
  `local` wherever a run shows its model.
- Features that need a model say that no model is configured. Organization settings › Models shows
  each kind of model and why it is off.

## With a local model server

Set the vendor, its address and a model. A server has no default model, so `MODEL` is required:

```sh
MODEL_PROVIDER=ollama            # or llama.cpp, litellm, custom
MODEL_BASE_URL=http://ollama:11434
MODEL=llama3.3
# A local model costs nothing: price it at 0, or each call counts at a high fallback rate
# against the budgets of the eval gate.
MODEL_PRICES={"llama3.3":{"input":0,"output":0}}
# A local model's window is small.
MODEL_MAX_OUTPUT_TOKENS=8192
```

`MODEL_FEATURE_<ID>` gives one feature a model of its own, ahead of `MODEL`.

## What works, and what stays off

| Feature | On a local server | Why |
| --- | --- | --- |
| Names of workflows, intents and topics | Works | Text models (`workflow_label`, `intent_names`, `topics_names`) |
| The match-quality analyst | Works | Text model (`match_quality_analyst`) |
| The eval gate: replays, What-if, stand-ins, judges, test drafts | Works | Text and chat models. A small model gives weaker replays and verdicts |
| The Playground's embeddings | Works | `EMBEDDING_BASE_URL` and `EMBEDDING_MODEL` (below) |
| Fix drafts | Off | Only a priced `claude-sonnet-*` model runs them; any other model's draft is refused by its budget |
| The match-quality judge | Off | Decision model |
| Workflow decisions and topic placement | Off | Decision model |
| Sentiment analysis's closed questions | Off | Decision model. The outcome reading still runs on rules and the sentiment lexicon |
| The Project Agent and the User Agent (`FF_AGENTS`) | Off | Claude only (`ANTHROPIC_API_KEY` or `ANTHROPIC_BACKEND=bedrock`) |

The decision model has no local vendor. OpenAI's vendor posts to `/v1/decisions`, and every other
vendor speaks System One (`/v1/systemone`). Neither Ollama nor llama.cpp serves them. With
`DECISION_PROVIDER` unset and no `OPENAI_API_KEY`, the decision features stay off and nothing is
sent.

## Embeddings on a local server

Ollama and llama.cpp (started with `--embeddings`) serve OpenAI's `/v1/embeddings`. Name the model
the server serves:

```sh
EMBEDDING_BASE_URL=http://ollama:11434/v1
EMBEDDING_MODEL=nomic-embed-text
```

The app refuses to start when:

- `EMBEDDING_BASE_URL` is not an `http://` or `https://` address;
- `EMBEDDING_BASE_URL` is set without `EMBEDDING_MODEL`. The one exception is `api.openai.com`,
  where unset is `text-embedding-3-small`.

The OpenAI key, base URL and embedding model are never sent to `EMBEDDING_BASE_URL`.

## Fully offline

With no key and no server, the install makes no outbound model call. Turn off the image's other
outbound traffic too: leave the self-telemetry settings (`OTEL_EXPORTER_OTLP_*`,
`RATEL_SELF_TELEMETRY_*`) and `RATEL_CLOUD_API_KEY` unset.
