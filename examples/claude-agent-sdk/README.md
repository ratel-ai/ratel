# Claude Agent SDK example

A small [Claude Agent SDK](https://docs.claude.com/en/api/agent-sdk/overview) agent with one
in-process MCP tool (`get_weather`). The Agent SDK runs Claude Code in a child process, and
Claude Code exports OpenTelemetry traces itself. The example turns that on with environment
variables and points it at a Ratel install. No OpenTelemetry package is needed in your code.

## What you need

- Node.js 24 or later.
- A running Ratel install. The examples use `http://localhost:3000` by default.
- A project API key: in the console, open **Project settings > API keys** and create a key.
- An Anthropic API key: the agent calls `claude-haiku-5-5`.

## Run it

1. Install the dependencies:

   ```sh
   cd examples/claude-agent-sdk
   npm install
   ```

2. Set the keys:

   ```sh
   export RATEL_API_KEY=rtl_...           # the project API key
   export ANTHROPIC_API_KEY=sk-ant-...
   export RATEL_BASE_URL=http://localhost:3000   # optional, this is the default
   ```

3. Run the agent:

   ```sh
   npm start
   ```

   It prints the answer, then `Sent session <id> to http://localhost:3000.`

4. In the console, open **Traces**. The newest trace is from the service
   `ratel-example-claude-agent-sdk`.

## What you see in Ratel

One trace per run:

- `claude_code.interaction`, the agent turn.
- `claude_code.llm_request` model calls with their model and token counts: two for the agent,
  and often one small call that Claude Code makes for itself. The input tokens include Claude
  Code's own system prompt.
- `claude_code.tool` for the `get_weather` call, with `claude_code.tool.execution` inside it.
- The session is the `sessionId` the example passes to `query()`. The user is the id that Claude
  Code puts on its spans.

## How it connects

The example passes these variables to the Claude Code process through `options.env`:

| Variable | Value | Why |
| --- | --- | --- |
| `CLAUDE_CODE_ENABLE_TELEMETRY` | `1` | Turns telemetry on. |
| `CLAUDE_CODE_ENHANCED_TELEMETRY_BETA` | `1` | Turns the traces on (beta). |
| `OTEL_TRACES_EXPORTER` | `otlp` | Sends the traces over OTLP. |
| `OTEL_EXPORTER_OTLP_PROTOCOL` | `http/protobuf` | Ratel takes OTLP over HTTP. |
| `OTEL_EXPORTER_OTLP_ENDPOINT` | `${RATEL_BASE_URL}` | Ratel serves the standard `/v1/traces` path. |
| `OTEL_EXPORTER_OTLP_HEADERS` | `Authorization=Bearer ${RATEL_API_KEY}` | The project API key. |
| `OTEL_SERVICE_NAME` | `ratel-example-claude-agent-sdk` | The service name in Ratel. |
| `OTEL_LOG_TOOL_DETAILS` | `1` | Tool names and arguments on the tool spans. |
| `OTEL_LOGS_EXPORTER`, `OTEL_METRICS_EXPORTER` | `none` | Ratel keeps only `gen_ai.*` and `ratel.*` log events, and Claude Code's are `claude_code.*`. |

The same variables work for the Claude Code CLI itself: set them in your shell or in the `env`
block of `.claude/settings.json`.

`settingSources: []` keeps your own Claude Code settings out of the run, and `tools: []` turns off
the built-in tools, so the agent can only call `get_weather`.

To use another model, set `RATEL_EXAMPLE_MODEL` (an Anthropic model id).
