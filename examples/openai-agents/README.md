# OpenAI Agents SDK example (Python)

A small [OpenAI Agents SDK](https://openai.github.io/openai-agents-python/) agent with one tool
(`get_weather`). The SDK has its own trace events; the
[OpenInference](https://github.com/Arize-ai/openinference) instrumentation turns them into
OpenTelemetry spans, and a stock OTLP exporter sends them to a Ratel install.

## What you need

- [uv](https://docs.astral.sh/uv/). `uv run` reads the dependencies from the top of `agent.py`
  and installs them (Python 3.11 to 3.13).
- A running Ratel install. The examples use `http://localhost:3000` by default.
- A project API key: in the console, open **Project settings > API keys** and create a key.
- A model key: `OPENAI_API_KEY` (the agent uses `gpt-5-mini`), or `ANTHROPIC_API_KEY` (the agent
  uses `claude-haiku-5-5` through Anthropic's OpenAI-compatible API).

## Run it

1. Set the keys:

   ```sh
   cd examples/openai-agents
   export RATEL_API_KEY=rtl_...           # the project API key
   export OPENAI_API_KEY=sk-...           # or ANTHROPIC_API_KEY=sk-ant-...
   export RATEL_BASE_URL=http://localhost:3000   # optional, this is the default
   ```

2. Run the agent:

   ```sh
   uv run agent.py
   ```

   It prints the answer, then `Sent the trace to http://localhost:3000.`

3. In the console, open **Traces**. The newest trace is from the service
   `ratel-example-openai-agents`.

## What you see in Ratel

One trace per run:

- `Agent workflow` and `Weather agent`, the run and the agent.
- Two `generation` model calls with their model and token counts.
- `get_weather`, the tool call.
- Session `example-openai-agents` and user `example-user`.

## How it connects

- A `TracerProvider` with `OTLPSpanExporter` posts to `${RATEL_BASE_URL}/api/v1/traces` with
  `Authorization: Bearer ${RATEL_API_KEY}`.
- `OpenAIAgentsInstrumentor().instrument(tracer_provider=provider)` replaces the SDK's default
  trace exporter (to the OpenAI dashboard). Pass `exclusive_processor=False` to keep both.
- `using_session(...)` and `using_user(...)` from `openinference.instrumentation` put the
  session and user on every span in the block.
- Add `openinference-instrumentation-openai` to also get a span for each raw OpenAI client call
  (nested under each `generation`).

To use another model, set `RATEL_EXAMPLE_MODEL`.
