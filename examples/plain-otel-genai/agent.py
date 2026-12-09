# /// script
# requires-python = ">=3.11,<3.14"
# dependencies = [
#   "httpx==0.29.0",
#   "opentelemetry-sdk==1.46.1",
#   "opentelemetry-exporter-otlp-proto-http==1.46.1",
# ]
# ///
"""An agent loop with no framework, instrumented by hand with OTel GenAI spans.

Use this as the template when your agent framework emits no telemetry: wrap
the run in an `invoke_agent` span, each model call in a `chat` span and each
tool call in an `execute_tool` span, with the `gen_ai.*` attributes from the
OpenTelemetry GenAI semantic conventions. Each model call also emits a
`gen_ai.client.inference.operation.details` log event with its messages, to
show how logs reach Ratel (Ratel keeps `gen_ai.*` and `ratel.*` log events). Run it with `uv run agent.py` (see README.md).
"""

import json
import os
import sys
from typing import Any

import httpx
from opentelemetry.exporter.otlp.proto.http.log_exporter import OTLPLogExporter
from opentelemetry.exporter.otlp.proto.http.trace_exporter import OTLPSpanExporter
from opentelemetry.sdk.logs import LoggerProvider
from opentelemetry.sdk.logs.export import BatchLogRecordProcessor
from opentelemetry.sdk.resources import Resource
from opentelemetry.sdk.trace import TracerProvider
from opentelemetry.sdk.trace.export import BatchSpanProcessor
from opentelemetry.trace import SpanKind, Status, StatusCode

BASE_URL = os.environ.get("RATEL_BASE_URL", "http://localhost:3000").rstrip("/")
API_KEY = os.environ.get("RATEL_API_KEY")
ANTHROPIC_API_KEY = os.environ.get("ANTHROPIC_API_KEY")
MODEL = os.environ.get("RATEL_EXAMPLE_MODEL", "claude-haiku-5-5")
if not API_KEY:
    sys.exit("Set RATEL_API_KEY to a project API key (Settings > API keys in the console).")
if not ANTHROPIC_API_KEY:
    sys.exit("Set ANTHROPIC_API_KEY: the agent calls a Claude model.")

SESSION_ID = "example-plain-otel-genai"
USER_ID = "example-user"
HEADERS = {"Authorization": f"Bearer {API_KEY}"}
resource = Resource.create({"service.name": "ratel-example-plain-otel-genai"})

tracer_provider = TracerProvider(resource=resource)
tracer_provider.add_span_processor(
    BatchSpanProcessor(OTLPSpanExporter(endpoint=f"{BASE_URL}/api/v1/traces", headers=HEADERS))
)
tracer = tracer_provider.get_tracer("ratel-example")

logger_provider = LoggerProvider(resource=resource)
logger_provider.add_log_record_processor(
    BatchLogRecordProcessor(OTLPLogExporter(endpoint=f"{BASE_URL}/api/v1/logs", headers=HEADERS))
)
event_logger = logger_provider.get_logger("ratel-example")

WEATHER = {"paris": {"temp_c": 14, "rain_chance": 0.7}, "lisbon": {"temp_c": 22, "rain_chance": 0.1}}
TOOLS = [
    {
        "name": "get_weather",
        "description": "Get today's weather for a city.",
        "input_schema": {
            "type": "object",
            "properties": {"city": {"type": "string", "description": "City name, e.g. Paris"}},
            "required": ["city"],
        },
    }
]
SYSTEM = "You answer questions about the weather. Use the get_weather tool."


def chat(client: httpx.Client, messages: list[dict[str, Any]]) -> dict[str, Any]:
    """One model call, wrapped in a GenAI `chat` span."""
    with tracer.start_as_current_span(f"chat {MODEL}", kind=SpanKind.CLIENT) as span:
        span.set_attributes(
            {
                "gen_ai.operation.name": "chat",
                "gen_ai.provider.name": "anthropic",
                "gen_ai.request.model": MODEL,
                "gen_ai.conversation.id": SESSION_ID,
            }
        )
        response = client.post(
            "https://api.anthropic.com/v1/messages",
            headers={"x-api-key": ANTHROPIC_API_KEY, "anthropic-version": "2023-06-01"},
            json={"model": MODEL, "max_tokens": 1024, "system": SYSTEM, "tools": TOOLS, "messages": messages},
        )
        response.raise_for_status()
        body = response.json()
        span.set_attributes(
            {
                "gen_ai.response.model": body["model"],
                "gen_ai.response.id": body["id"],
                "gen_ai.response.finish_reasons": [body["stop_reason"]],
                "gen_ai.usage.input_tokens": body["usage"]["input_tokens"],
                "gen_ai.usage.output_tokens": body["usage"]["output_tokens"],
            }
        )
        # Emitted inside the span, so the event carries its trace and span ids.
        event_logger.emit(
            event_name="gen_ai.client.inference.operation.details",
            attributes={
                "gen_ai.operation.name": "chat",
                "gen_ai.request.model": MODEL,
                "gen_ai.input.messages": json.dumps(messages),
                "gen_ai.output.messages": json.dumps([{"role": "assistant", "content": body["content"]}]),
            },
        )
        return body


def execute_tool(call: dict[str, Any]) -> dict[str, Any]:
    """One tool call, wrapped in a GenAI `execute_tool` span."""
    with tracer.start_as_current_span(f"execute_tool {call['name']}", kind=SpanKind.INTERNAL) as span:
        span.set_attributes(
            {
                "gen_ai.operation.name": "execute_tool",
                "gen_ai.tool.name": call["name"],
                "gen_ai.tool.call.id": call["id"],
                "gen_ai.tool.call.arguments": json.dumps(call["input"]),
            }
        )
        if call["name"] != "get_weather":
            span.set_status(Status(StatusCode.ERROR, "unknown tool"))
            return {"error": f"unknown tool {call['name']}"}
        result = WEATHER.get(call["input"]["city"].lower(), {"temp_c": 18, "rain_chance": 0.3})
        span.set_attribute("gen_ai.tool.call.result", json.dumps(result))
        return result


def run(question: str) -> str:
    """The agent loop: call the model, run the tools it asks for, until it answers."""
    with tracer.start_as_current_span("invoke_agent weather-agent") as span:
        span.set_attributes(
            {
                "gen_ai.operation.name": "invoke_agent",
                "gen_ai.agent.name": "weather-agent",
                "gen_ai.conversation.id": SESSION_ID,
                "user.id": USER_ID,
            }
        )
        messages: list[dict[str, Any]] = [{"role": "user", "content": question}]
        with httpx.Client(timeout=60) as client:
            for _ in range(5):
                reply = chat(client, messages)
                messages.append({"role": "assistant", "content": reply["content"]})
                calls = [block for block in reply["content"] if block["type"] == "tool_use"]
                if not calls:
                    return "".join(block["text"] for block in reply["content"] if block["type"] == "text")
                results = [
                    {"type": "tool_result", "tool_use_id": call["id"], "content": json.dumps(execute_tool(call))}
                    for call in calls
                ]
                messages.append({"role": "user", "content": results})
        raise RuntimeError("the agent did not answer in 5 model calls")


def main() -> None:
    print(run("What's the weather in Paris today? Should I bring an umbrella?"))
    # Flush the last spans and logs before the process exits.
    tracer_provider.shutdown()
    logger_provider.shutdown()
    print(f"Sent the trace and logs to {BASE_URL}. Open Traces in the console to see them.")


if __name__ == "__main__":
    main()
