# /// script
# requires-python = ">=3.11,<3.14"
# dependencies = [
#   "langgraph==1.2.25",
#   "langchain-anthropic==1.9.0",
#   "openinference-instrumentation-langchain==0.1.91",
#   "opentelemetry-sdk==1.46.1",
#   "opentelemetry-exporter-otlp-proto-http==1.46.1",
# ]
# ///
"""A small LangGraph agent that sends its traces to a Ratel install.

OpenInference's LangChain instrumentation turns each graph node, model call
and tool call into an OpenTelemetry span; the OTLP exporter below posts them
to Ratel with a project API key. Run it with `uv run agent.py` (see README.md).
"""

import os
import sys

from langchain_anthropic import ChatAnthropic
from langchain_core.tools import tool
from langgraph.graph import START, MessagesState, StateGraph
from langgraph.prebuilt import ToolNode, tools_condition
from openinference.instrumentation import using_session, using_user
from openinference.instrumentation.langchain import LangChainInstrumentor
from opentelemetry.exporter.otlp.proto.http.trace_exporter import OTLPSpanExporter
from opentelemetry.sdk.resources import Resource
from opentelemetry.sdk.trace import TracerProvider
from opentelemetry.sdk.trace.export import BatchSpanProcessor

BASE_URL = os.environ.get("RATEL_BASE_URL", "http://localhost:3000").rstrip("/")
API_KEY = os.environ.get("RATEL_API_KEY")
if not API_KEY:
    sys.exit("Set RATEL_API_KEY to a project API key (Settings > API keys in the console).")
if not os.environ.get("ANTHROPIC_API_KEY"):
    sys.exit("Set ANTHROPIC_API_KEY: the agent calls a Claude model.")

provider = TracerProvider(resource=Resource.create({"service.name": "ratel-example-langgraph"}))
provider.add_span_processor(
    BatchSpanProcessor(
        OTLPSpanExporter(
            endpoint=f"{BASE_URL}/api/v1/traces",
            headers={"Authorization": f"Bearer {API_KEY}"},
        )
    )
)
LangChainInstrumentor().instrument(tracer_provider=provider)

WEATHER = {"paris": {"temp_c": 14, "rain_chance": 0.7}, "lisbon": {"temp_c": 22, "rain_chance": 0.1}}


@tool
def get_weather(city: str) -> dict[str, float]:
    """Get today's weather for a city, e.g. Paris."""
    return WEATHER.get(city.lower(), {"temp_c": 18, "rain_chance": 0.3})


model = ChatAnthropic(model=os.environ.get("RATEL_EXAMPLE_MODEL", "claude-haiku-5-5")).bind_tools([get_weather])
SYSTEM = ("system", "You answer questions about the weather. Use the get_weather tool.")


def call_model(state: MessagesState) -> dict[str, list]:
    return {"messages": [model.invoke([SYSTEM, *state["messages"]])]}


# agent -> tools -> agent, until the model answers without a tool call.
graph = StateGraph(MessagesState)
graph.add_node("agent", call_model)
graph.add_node("tools", ToolNode([get_weather]))
graph.add_edge(START, "agent")
graph.add_conditional_edges("agent", tools_condition)
graph.add_edge("tools", "agent")
agent = graph.compile(name="weather-agent")


def main() -> None:
    question = "What's the weather in Paris today? Should I bring an umbrella?"
    with using_session("example-langgraph"), using_user("example-user"):
        state = agent.invoke({"messages": [("user", question)]})
    print(state["messages"][-1].text)
    # Flush the last spans before the process exits.
    provider.shutdown()
    print(f"Sent the trace to {BASE_URL}. Open Traces in the console to see it.")


if __name__ == "__main__":
    main()
