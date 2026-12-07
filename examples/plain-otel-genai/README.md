# Plain OpenTelemetry GenAI example (Python)

An agent loop with no framework: it calls the Anthropic Messages API over HTTP and runs one tool
(`get_weather`). The spans and log events are written by hand with the OpenTelemetry SDK and the
[GenAI semantic conventions](https://opentelemetry.io/docs/specs/semconv/gen-ai/). Use it as the
template when your framework emits no telemetry, or to see what Ratel reads.

## What you need

- [uv](https://docs.astral.sh/uv/). `uv run` reads the dependencies from the top of `agent.py`
  and installs them (Python 3.11 to 3.13).
- A running Ratel install. The examples use `http://localhost:3000` by default.
- A project API key: in the console, open **Project settings > API keys** and create a key.
- An Anthropic API key: the agent calls `claude-haiku-5-5`.

## Run it

1. Set the keys:

   ```sh
   cd examples/plain-otel-genai
   export RATEL_API_KEY=rtl_...           # the project API key
   export ANTHROPIC_API_KEY=sk-ant-...
   export RATEL_BASE_URL=http://localhost:3000   # optional, this is the default
   ```

2. Run the agent:

   ```sh
   uv run agent.py
   ```

   It prints the answer, then `Sent the trace and logs to http://localhost:3000.`

3. In the console, open **Traces**. The newest trace is from the service
   `ratel-example-plain-otel-genai`.

## What you see in Ratel

One trace per run, plus one log event per model call:

| Span or event | Attributes |
| --- | --- |
| `invoke_agent weather-agent` | `gen_ai.operation.name=invoke_agent`, `gen_ai.agent.name`, `gen_ai.conversation.id`, `user.id` |
| `chat claude-haiku-5-5` (one per model call) | `gen_ai.operation.name=chat`, `gen_ai.provider.name`, `gen_ai.request.model`, `gen_ai.response.model`, `gen_ai.usage.input_tokens`, `gen_ai.usage.output_tokens` |
| `execute_tool get_weather` | `gen_ai.operation.name=execute_tool`, `gen_ai.tool.name`, `gen_ai.tool.call.id`, `gen_ai.tool.call.arguments`, `gen_ai.tool.call.result` |
| `gen_ai.client.inference.operation.details` log event | `gen_ai.input.messages`, `gen_ai.output.messages`, linked to its `chat` span |

The session is `example-plain-otel-genai` and the user is `example-user`. Ratel reads the
session and user from the root span, so the child spans do not need to repeat them.

## How it connects

- Spans: `OTLPSpanExporter` posts to `${RATEL_BASE_URL}/api/v1/traces`.
- Logs: `OTLPLogExporter` posts to `${RATEL_BASE_URL}/api/v1/logs`. Ratel keeps log events whose
  name starts with `gen_ai.` or `ratel.` and drops other log records.
- Both send `Authorization: Bearer ${RATEL_API_KEY}`.
- Ratel also serves the standard OTLP paths `/v1/traces` and `/v1/logs`, so
  `OTEL_EXPORTER_OTLP_ENDPOINT=${RATEL_BASE_URL}` works with exporters that read the environment.

To use another model, set `RATEL_EXAMPLE_MODEL` (an Anthropic model id).
