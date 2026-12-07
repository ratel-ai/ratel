# Mastra example

A small [Mastra](https://mastra.ai) agent with one tool (`get_weather`). It sends its traces to a
Ratel install through Mastra's observability layer and `@mastra/otel-exporter`.

## What you need

- Node.js 24 or later.
- A running Ratel install. The examples use `http://localhost:3000` by default.
- A project API key: in the console, open **Project settings > API keys** and create a key.
- An Anthropic API key: the agent calls `anthropic/claude-haiku-5-5` through Mastra's model router.

## Run it

1. Install the dependencies:

   ```sh
   cd examples/mastra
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

4. In the console, open **Traces**. The newest trace is from the service `ratel-example-mastra`.

## What you see in Ratel

One trace per run:

- `invoke_agent Weather agent`, the agent run.
- Two `chat claude-haiku-5-5` model calls with their token counts.
- `execute_tool get_weather`, the tool call.
- Mastra's own step and processor spans (`agent_step`, `processor_run`, `model_chunk`).
- Session `example-mastra` and user `example-user`.

## How it connects

- `OtelExporter` with the `custom` provider posts OTLP protobuf to
  `${RATEL_BASE_URL}/api/v1/traces` with `Authorization: Bearer ${RATEL_API_KEY}`.
- The session and user go in `tracingOptions.metadata`. Ratel reads them as
  `mastra.metadata.sessionId` and `mastra.metadata.userId`. `metadataMapping` also copies them
  to the standard `session.id` and `user.id` keys.
- With Mastra memory, the memory thread is the session and the resource id is the user.
- `mastra.shutdown()` flushes the last spans before the process exits.

To use another model, set `RATEL_EXAMPLE_MODEL` (an Anthropic model id).
