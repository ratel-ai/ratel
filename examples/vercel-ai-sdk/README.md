# Vercel AI SDK example

A small [AI SDK](https://ai-sdk.dev) agent with one tool (`get_weather`). It sends its traces to a
Ratel install through the AI SDK's own OpenTelemetry integration (`@ai-sdk/otel`) and a stock
OTLP exporter.

## What you need

- Node.js 24 or later.
- A running Ratel install. The examples use `http://localhost:3000` by default.
- A project API key: in the console, open **Project settings > API keys** and create a key.
- An Anthropic API key: the agent calls `claude-haiku-5-5`.

## Run it

1. Install the dependencies:

   ```sh
   cd examples/vercel-ai-sdk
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

   It prints the answer, then `Sent the trace to http://localhost:3000.`

4. In the console, open **Traces**. The newest trace is from the service
   `ratel-example-vercel-ai-sdk`.

## What you see in Ratel

One trace per run:

- `invoke_agent claude-haiku-5-5`, the agent run (agent `weather-agent`, from `functionId`).
- Two `chat claude-haiku-5-5` model calls with their token counts.
- `execute_tool get_weather`, the tool call.
- Session `example-vercel-ai-sdk` and user `example-user`.

## How it connects

- `NodeSDK` with `OTLPTraceExporter` posts to `${RATEL_BASE_URL}/api/v1/traces` with
  `Authorization: Bearer ${RATEL_API_KEY}`.
- `registerTelemetry(new OpenTelemetry({ runtimeContext: true }))` turns the AI SDK spans on.
- AI SDK 7 has no `metadata` field. Ratel reads the session and user from the runtime context
  (`ai.settings.context.sessionId` and `ai.settings.context.userId`), so the call passes
  `runtimeContext` and lists both keys in `telemetry.includeRuntimeContext`.
- Prompts and outputs are recorded by default. Set `telemetry.recordInputs` or
  `telemetry.recordOutputs` to `false` to keep them out of the spans.

To use another model, set `RATEL_EXAMPLE_MODEL` (an Anthropic model id).
