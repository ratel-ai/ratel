# /// script
# requires-python = ">=3.11,<3.14"
# dependencies = [
#   "openai-agents==0.26.2",
#   "openinference-instrumentation-openai-agents==2.9.0",
#   "opentelemetry-sdk==1.46.1",
#   "opentelemetry-exporter-otlp-proto-http==1.46.1",
# ]
# ///
"""A small OpenAI Agents SDK agent that sends its traces to a Ratel install.

OpenInference turns the Agents SDK's own trace events into OpenTelemetry
spans; the OTLP exporter below posts them to Ratel with a project API key.
Run it with `uv run agent.py` (see README.md).
"""

import asyncio
import os
import sys

from agents import Agent, OpenAIChatCompletionsModel, Runner, function_tool
from openai import AsyncOpenAI
from openinference.instrumentation import using_session, using_user
from openinference.instrumentation.openai_agents import OpenAIAgentsInstrumentor
from opentelemetry.exporter.otlp.proto.http.trace_exporter import OTLPSpanExporter
from opentelemetry.sdk.resources import Resource
from opentelemetry.sdk.trace import TracerProvider
from opentelemetry.sdk.trace.export import BatchSpanProcessor

BASE_URL = os.environ.get("RATEL_BASE_URL", "http://localhost:3000").rstrip("/")
API_KEY = os.environ.get("RATEL_API_KEY")
if not API_KEY:
    sys.exit("Set RATEL_API_KEY to a project API key (Settings > API keys in the console).")


def model() -> OpenAIChatCompletionsModel:
    """OpenAI when OPENAI_API_KEY is set, else Claude through its OpenAI-compatible API."""
    if os.environ.get("OPENAI_API_KEY"):
        name = os.environ.get("RATEL_EXAMPLE_MODEL", "gpt-5-mini")
        return OpenAIChatCompletionsModel(model=name, openai_client=AsyncOpenAI())
    if key := os.environ.get("ANTHROPIC_API_KEY"):
        name = os.environ.get("RATEL_EXAMPLE_MODEL", "claude-haiku-5-5")
        client = AsyncOpenAI(base_url="https://api.anthropic.com/v1/", api_key=key)
        return OpenAIChatCompletionsModel(model=name, openai_client=client)
    sys.exit("Set OPENAI_API_KEY or ANTHROPIC_API_KEY: the agent calls a model.")


provider = TracerProvider(resource=Resource.create({"service.name": "ratel-example-openai-agents"}))
provider.add_span_processor(
    BatchSpanProcessor(
        OTLPSpanExporter(
            endpoint=f"{BASE_URL}/api/v1/traces",
            headers={"Authorization": f"Bearer {API_KEY}"},
        )
    )
)
# Replaces the SDK's default exporter (to OpenAI) with OpenInference.
OpenAIAgentsInstrumentor().instrument(tracer_provider=provider)

WEATHER = {"paris": {"temp_c": 14, "rain_chance": 0.7}, "lisbon": {"temp_c": 22, "rain_chance": 0.1}}


@function_tool
def get_weather(city: str) -> dict[str, float]:
    """Get today's weather for a city.

    Args:
        city: City name, e.g. Paris.
    """
    return WEATHER.get(city.lower(), {"temp_c": 18, "rain_chance": 0.3})


agent = Agent(
    name="Weather agent",
    instructions="You answer questions about the weather. Use the get_weather tool.",
    model=model(),
    tools=[get_weather],
)


async def main() -> None:
    with using_session("example-openai-agents"), using_user("example-user"):
        result = await Runner.run(agent, "What's the weather in Paris today? Should I bring an umbrella?")
    print(result.final_output)
    # Flush the last spans before the process exits.
    provider.shutdown()
    print(f"Sent the trace to {BASE_URL}. Open Traces in the console to see it.")


if __name__ == "__main__":
    asyncio.run(main())
