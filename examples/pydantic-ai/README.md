# pydantic-ai example (Python)

A small [pydantic-ai](https://ai.pydantic.dev) agent with one tool (`get_weather`). pydantic-ai
emits OpenTelemetry GenAI spans itself; a stock OTLP exporter sends them to a Ratel install. No
Logfire account is needed.

## What you need

- [uv](https://docs.astral.sh/uv/). `uv run` reads the dependencies from the top of `agent.py`
  and installs them (Python 3.11 to 3.13).
- A running Ratel install. The examples use `http://localhost:3000` by default.
- A project API key: in the console, open **Project settings > API keys** and create a key.
- An Anthropic API key: the agent calls `anthropic:claude-haiku-5-5`.

## Run it

1. Set the keys:

   ```sh
   cd examples/pydantic-ai
   export RATEL_API_KEY=rtl_...           # the project API key
   export ANTHROPIC_API_KEY=sk-ant-...
   export RATEL_BASE_URL=http://localhost:3000   # optional, this is the default
   ```

2. Run the agent:

   ```sh
   uv run agent.py
   ```

   It prints the answer, then `Sent the trace to http://localhost:3000.`

3. In the console, open **Traces**. The newest trace is from the service
   `ratel-example-pydantic-ai`.

## What you see in Ratel

One trace per run:

- `weather request`, the parent span that carries the user.
- `invoke_agent weather-agent`, the agent run.
- Two `chat claude-haiku-5-5` model calls with their token counts.
- `execute_tool get_weather`, the tool call.
- Session `example-pydantic-ai` and user `example-user`.

The Anthropic Python SDK also emits its own `anthropic.messages.create` span under each `chat`
span when a global tracer provider is set. Ratel counts each model call once. Set
`ANTHROPIC_OPEN_TELEMETRY=false` to turn those spans off.

## How it connects

- A `TracerProvider` with `OTLPSpanExporter` posts to `${RATEL_BASE_URL}/api/v1/traces` with
  `Authorization: Bearer ${RATEL_API_KEY}`. It is set as the global provider.
- `Agent.instrument_all()` turns the spans on for every agent.
- `run_sync(..., conversation_id=...)` sets `gen_ai.conversation.id`, which Ratel reads as the
  session. pydantic-ai has no user field, so a parent span carries `user.id`.

To use another model, set `RATEL_EXAMPLE_MODEL` (an Anthropic model id).
