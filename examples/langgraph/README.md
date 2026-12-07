# LangGraph example (Python)

A small [LangGraph](https://langchain-ai.github.io/langgraph/) agent: a `StateGraph` with a model
node and a tool node (`get_weather`). The
[OpenInference](https://github.com/Arize-ai/openinference) LangChain instrumentation turns each
node, model call and tool call into an OpenTelemetry span, and a stock OTLP exporter sends them to
a Ratel install.

## What you need

- [uv](https://docs.astral.sh/uv/). `uv run` reads the dependencies from the top of `agent.py`
  and installs them (Python 3.11 to 3.13).
- A running Ratel install. The examples use `http://localhost:3000` by default.
- A project API key: in the console, open **Project settings > API keys** and create a key.
- An Anthropic API key: the agent calls `claude-haiku-5-5` through `langchain-anthropic`.

## Run it

1. Set the keys:

   ```sh
   cd examples/langgraph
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
   `ratel-example-langgraph`.

## What you see in Ratel

One trace per run:

- `weather-agent`, the compiled graph.
- The graph nodes `agent` and `tools`, and the edge check `tools_condition`.
- Two `ChatAnthropic` model calls with their model and token counts.
- `get_weather`, the tool call.
- Session `example-langgraph` and user `example-user`.

## How it connects

- A `TracerProvider` with `OTLPSpanExporter` posts to `${RATEL_BASE_URL}/api/v1/traces` with
  `Authorization: Bearer ${RATEL_API_KEY}`.
- `LangChainInstrumentor().instrument(tracer_provider=provider)` covers LangGraph too, because
  LangGraph runs on LangChain's callbacks. The same setup works for a `create_agent` agent.
- `using_session(...)` and `using_user(...)` from `openinference.instrumentation` put the
  session and user on every span in the block.

To use another model, set `RATEL_EXAMPLE_MODEL` (an Anthropic model id).
