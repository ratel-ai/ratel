# Streamable HTTP MCP example (Python)

A minimal remote Model Context Protocol (MCP) Streamable HTTP client instrumented by hand with the
OpenTelemetry SDK and [GenAI semantic conventions](https://opentelemetry.io/docs/specs/semconv/gen-ai/).
It runs the full MCP JSON-RPC 2.0 handshake (`initialize` -> `notifications/initialized` ->
`tools/list` -> `tools/call`) with `MCP-Protocol-Version` and `Mcp-Session-Id` headers, enforces a
read-only tool allowlist, and exports traces to Ratel over OTLP HTTP.

## What you need

- [uv](https://docs.astral.sh/uv/) (Python 3.11 to 3.13) for OTLP trace export, or plain Python 3
  for `--mock` offline runs.
- A running Ratel install (`http://localhost:3000` by default) and a project API key
  (**Project settings > API keys**) when exporting live traces.

## Run it

### 1. Offline smoke test (no Ratel or network required)

```sh
python3 examples/mcp-streamable-http/agent.py --mock
```

### 2. Local MCP server with Ratel trace export

```sh
export RATEL_API_KEY=rtl_...
export RATEL_BASE_URL=http://localhost:3000   # optional, this is the default
uv run examples/mcp-streamable-http/agent.py
```

### 3. Live public read-only MCP endpoint (Battle Training)

```sh
export RATEL_API_KEY=rtl_...
uv run examples/mcp-streamable-http/agent.py \
  --url https://api.battle.training/mcp \
  --tool get_ladder \
  --args '{"ladder_id": "s3-standard"}'
```

In the Ratel console, open **Traces**. The newest trace is from the service
`ratel-example-mcp-streamable-http`.

## What you see in Ratel

| Span | Attributes |
| --- | --- |
| `invoke_agent mcp-streamable-http-agent` | `gen_ai.operation.name=invoke_agent`, `gen_ai.agent.name`, `gen_ai.conversation.id`, `user.id` |
| `mcp initialize` | `gen_ai.operation.name=execute_tool`, `mcp.method.name=initialize`, `server.address`, `mcp.server.name` |
| `mcp tools/list` | `gen_ai.operation.name=execute_tool`, `mcp.method.name=tools/list`, `mcp.tools.count` |
| `execute_tool <tool_name>` | `gen_ai.operation.name=execute_tool`, `gen_ai.tool.name`, `gen_ai.tool.call.id`, `gen_ai.tool.call.arguments`, `gen_ai.tool.call.result` |

## Security note

Only connect to trusted MCP servers and keep remote tool invocation restricted to an explicit
read-only allowlist (`DEFAULT_READ_ONLY_TOOLS`) when tracing external MCP endpoints.
