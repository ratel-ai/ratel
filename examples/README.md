# Examples

Small runnable agents that send their traces to a Ratel install. Each one is the same weather
agent (one question, one `get_weather` tool, two model calls), built with a different framework,
so you can compare what each framework sends.

| Example | Language | How the telemetry is made | Signals |
| --- | --- | --- | --- |
| [`vercel-ai-sdk`](vercel-ai-sdk/) | TypeScript | `@ai-sdk/otel` (AI SDK 7) | traces |
| [`mastra`](mastra/) | TypeScript | `@mastra/otel-exporter` | traces |
| [`claude-agent-sdk`](claude-agent-sdk/) | TypeScript | Claude Code's own OpenTelemetry, set by environment variables | traces |
| [`openai-agents`](openai-agents/) | Python | OpenInference for the OpenAI Agents SDK | traces |
| [`langgraph`](langgraph/) | Python | OpenInference for LangChain | traces |
| [`pydantic-ai`](pydantic-ai/) | Python | pydantic-ai's built-in instrumentation | traces |
| [`plain-otel-genai`](plain-otel-genai/) | Python | Hand-written GenAI spans and log events, no framework | traces and logs |
| [`mcp-streamable-http`](mcp-streamable-http/) | Python | Hand-written GenAI spans for a Streamable HTTP MCP client | traces |

## Before you start

1. Start Ratel. The examples send to `http://localhost:3000` unless you set `RATEL_BASE_URL`.
2. In the console, open **Project settings > API keys** and create a key.
3. Set the environment that every example reads:

   ```sh
   export RATEL_API_KEY=rtl_...                  # the project API key
   export RATEL_BASE_URL=http://localhost:3000   # optional, this is the default
   export ANTHROPIC_API_KEY=sk-ant-...           # the model key (openai-agents also takes OPENAI_API_KEY)
   ```

4. Follow the README of the example. TypeScript examples run with `npm install && npm start`
   (Node.js 24 or later). Python examples run with `uv run agent.py`
   ([uv](https://docs.astral.sh/uv/) installs the dependencies listed at the top of the file).
5. In the console, open **Traces**. Each example has its own service name,
   `ratel-example-<folder>`, a session id and the user `example-user`.

Every example sends OTLP over HTTP to `${RATEL_BASE_URL}/api/v1/traces` (logs to
`/api/v1/logs`) with `Authorization: Bearer ${RATEL_API_KEY}`. Ratel also serves the standard
OTLP paths `/v1/traces` and `/v1/logs`, so `OTEL_EXPORTER_OTLP_ENDPOINT=${RATEL_BASE_URL}` works
too. Set `RATEL_EXAMPLE_MODEL` to change the model.
