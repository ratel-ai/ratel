# /// script
# requires-python = ">=3.11,<3.14"
# dependencies = [
#   "pydantic-ai-slim[anthropic]==2.79.0",
#   "opentelemetry-sdk==1.46.1",
#   "opentelemetry-exporter-otlp-proto-http==1.46.1",
# ]
# ///
"""A small pydantic-ai agent that sends its traces to a Ratel install.

pydantic-ai emits OpenTelemetry GenAI spans itself once instrumentation is on;
the OTLP exporter below posts them to Ratel with a project API key.
Run it with `uv run agent.py` (see README.md).
"""

import os
import sys

from opentelemetry import trace
from opentelemetry.exporter.otlp.proto.http.trace_exporter import OTLPSpanExporter
from opentelemetry.sdk.resources import Resource
from opentelemetry.sdk.trace import TracerProvider
from opentelemetry.sdk.trace.export import BatchSpanProcessor
from pydantic_ai import Agent

BASE_URL = os.environ.get("RATEL_BASE_URL", "http://localhost:3000").rstrip("/")
API_KEY = os.environ.get("RATEL_API_KEY")
if not API_KEY:
    sys.exit("Set RATEL_API_KEY to a project API key (Settings > API keys in the console).")
if not os.environ.get("ANTHROPIC_API_KEY"):
    sys.exit("Set ANTHROPIC_API_KEY: the agent calls a Claude model.")

provider = TracerProvider(resource=Resource.create({"service.name": "ratel-example-pydantic-ai"}))
provider.add_span_processor(
    BatchSpanProcessor(
        OTLPSpanExporter(
            endpoint=f"{BASE_URL}/api/v1/traces",
            headers={"Authorization": f"Bearer {API_KEY}"},
        )
    )
)
trace.set_tracer_provider(provider)
# Every agent now emits spans through the global tracer provider.
Agent.instrument_all()

WEATHER = {"paris": {"temp_c": 14, "rain_chance": 0.7}, "lisbon": {"temp_c": 22, "rain_chance": 0.1}}

agent = Agent(
    f"anthropic:{os.environ.get('RATEL_EXAMPLE_MODEL', 'claude-haiku-5-5')}",
    name="weather-agent",
    instructions="You answer questions about the weather. Use the get_weather tool.",
)


@agent.tool_plain
def get_weather(city: str) -> dict[str, float]:
    """Get today's weather for a city.

    Args:
        city: City name, e.g. Paris.
    """
    return WEATHER.get(city.lower(), {"temp_c": 18, "rain_chance": 0.3})


def main() -> None:
    tracer = trace.get_tracer("ratel-example")
    # pydantic-ai has no user field: a parent span carries the session and user.
    with tracer.start_as_current_span(
        "weather request",
        attributes={"session.id": "example-pydantic-ai", "user.id": "example-user"},
    ):
        result = agent.run_sync(
            "What's the weather in Paris today? Should I bring an umbrella?",
            conversation_id="example-pydantic-ai",
        )
    print(result.output)
    # Flush the last spans before the process exits.
    provider.shutdown()
    print(f"Sent the trace to {BASE_URL}. Open Traces in the console to see it.")


if __name__ == "__main__":
    main()
