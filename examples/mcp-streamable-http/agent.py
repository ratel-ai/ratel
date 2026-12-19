# /// script
# requires-python = ">=3.11,<3.14"
# dependencies = [
#   "opentelemetry-sdk==1.46.1",
#   "opentelemetry-exporter-otlp-proto-http==1.46.1",
# ]
# ///
"""Streamable HTTP MCP client example, instrumented with OpenTelemetry GenAI spans for Ratel.

Demonstrates hand-written OpenTelemetry GenAI semantic convention spans for a remote
Model Context Protocol (MCP) Streamable HTTP client (JSON-RPC 2.0 over HTTP with
``MCP-Protocol-Version`` and ``Mcp-Session-Id`` headers):
  - Root ``invoke_agent`` span with ``gen_ai.conversation.id`` and ``user.id``
  - Child ``mcp initialize`` and ``mcp tools/list`` spans
  - Child ``execute_tool <name>`` span with tool arguments and result attributes

Security note:
    Only connect to trusted MCP servers and enforce an explicit read-only tool
    allowlist before exposing remote tool calls to an autonomous agent.

Run offline with the built-in mock MCP server (no Ratel or network required):
    python3 examples/mcp-streamable-http/agent.py --mock

Run against a local MCP server and export traces to Ratel (default http://localhost:3000):
    export RATEL_API_KEY=rtl_...
    uv run examples/mcp-streamable-http/agent.py

Run against a public read-only MCP endpoint (e.g. Battle Training):
    export RATEL_API_KEY=rtl_...
    uv run examples/mcp-streamable-http/agent.py \
        --url https://api.battle.training/mcp \
        --tool get_ladder \
        --args '{"ladder_id": "s3-standard"}'
"""

from __future__ import annotations

import argparse
import contextlib
import json
import os
import sys
import threading
import urllib.error
import urllib.parse
import urllib.request
from collections.abc import Iterator
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Any

try:
    from opentelemetry.exporter.otlp.proto.http.trace_exporter import OTLPSpanExporter
    from opentelemetry.sdk.resources import Resource
    from opentelemetry.sdk.trace import TracerProvider
    from opentelemetry.sdk.trace.export import BatchSpanProcessor
    from opentelemetry.trace import SpanKind, Status, StatusCode

    OTEL_AVAILABLE = True
except ImportError:  # pragma: no cover - allows stdlib-only offline smoke runs
    OTEL_AVAILABLE = False
    SpanKind = None  # type: ignore[assignment]
    Status = None  # type: ignore[assignment]
    StatusCode = None  # type: ignore[assignment]

SERVICE_NAME = "ratel-example-mcp-streamable-http"
SESSION_ID = "example-mcp-streamable-http"
USER_ID = "example-user"
DEFAULT_RATEL_URL = "http://localhost:3000"
DEFAULT_MCP_URL = "http://localhost:8000/mcp"
MCP_PROTOCOL_VERSION = "2025-03-26"
DEFAULT_READ_ONLY_TOOLS = frozenset(
    {
        "get_ladder",
        "list_ladders",
        "list_matches",
        "get_match",
        "list_bots",
        "get_bot",
        "get_season",
        "ping",
    }
)


class _NoopSpan:
    """Minimal span recorder used when running offline without RATEL_API_KEY or OTel SDK."""

    def __init__(self, name: str, recorder: list[dict[str, Any]] | None = None) -> None:
        self.name = name
        self.attributes: dict[str, Any] = {}
        self.error: str | None = None
        if recorder is not None:
            recorder.append({"name": name, "attributes": self.attributes})

    def set_attributes(self, attrs: dict[str, Any]) -> None:
        self.attributes.update(attrs)

    def set_attribute(self, key: str, value: Any) -> None:
        self.attributes[key] = value

    def record_exception(self, exc: BaseException) -> None:
        self.error = str(exc)

    def set_status(self, *_args: Any, **_kwargs: Any) -> None:
        return None


class _SpanFactory:
    """Thin wrapper that emits real OTLP spans to Ratel when configured, or records locally."""

    def __init__(self, tracer: Any | None = None) -> None:
        self._tracer = tracer
        self.recorded_spans: list[dict[str, Any]] = []

    @contextlib.contextmanager
    def start(self, name: str, kind: str = "internal") -> Iterator[Any]:
        if self._tracer is not None and OTEL_AVAILABLE:
            otel_kind = SpanKind.CLIENT if kind == "client" else SpanKind.INTERNAL
            with self._tracer.start_as_current_span(name, kind=otel_kind) as span:
                yield span
            return
        span = _NoopSpan(name, self.recorded_spans)
        yield span


def build_tracer(
    *,
    ratel_base_url: str | None = None,
    ratel_api_key: str | None = None,
) -> tuple[_SpanFactory, Any | None]:
    """Configure an OTLPSpanExporter targeting Ratel when RATEL_API_KEY is available."""
    base_url = (ratel_base_url or os.environ.get("RATEL_BASE_URL", DEFAULT_RATEL_URL)).rstrip("/")
    api_key = ratel_api_key if ratel_api_key is not None else os.environ.get("RATEL_API_KEY")
    if not api_key or not OTEL_AVAILABLE:
        return _SpanFactory(None), None

    resource = Resource.create({"service.name": SERVICE_NAME})
    provider = TracerProvider(resource=resource)
    provider.add_span_processor(
        BatchSpanProcessor(
            OTLPSpanExporter(
                endpoint=f"{base_url}/api/v1/traces",
                headers={"Authorization": f"Bearer {api_key}"},
            )
        )
    )
    return _SpanFactory(provider.get_tracer("ratel-example")), provider


def parse_mcp_response(raw_body: bytes, content_type: str) -> dict[str, Any]:
    """Parse either application/json or text/event-stream MCP JSON-RPC responses."""
    text = raw_body.decode("utf-8", errors="replace").strip()
    if not text:
        return {}
    if "text/event-stream" in content_type.lower():
        data_lines: list[str] = []
        for line in text.splitlines():
            if line.startswith("data:"):
                payload = line[5:].strip()
                if payload and payload != "[DONE]":
                    data_lines.append(payload)
        if not data_lines:
            raise ValueError("Empty SSE response from MCP server")
        return json.loads(data_lines[-1])
    return json.loads(text)


class StreamableHttpMcpClient:
    """Minimal stdlib Streamable HTTP MCP client emitting Ratel-compatible GenAI spans."""

    def __init__(
        self,
        url: str,
        *,
        spans: _SpanFactory | None = None,
        timeout: float = 15.0,
        allowed_tools: frozenset[str] | None = DEFAULT_READ_ONLY_TOOLS,
    ) -> None:
        self.url = url
        self.spans = spans or _SpanFactory(None)
        self.timeout = timeout
        self.allowed_tools = allowed_tools
        self.session_id: str | None = None
        self._req_id = 0
        parsed = urllib.parse.urlparse(url)
        self._server_address = parsed.hostname or url

    def _post(self, payload: dict[str, Any], *, expect_response: bool = True) -> dict[str, Any]:
        headers = {
            "Content-Type": "application/json",
            "Accept": "application/json, text/event-stream",
            "MCP-Protocol-Version": MCP_PROTOCOL_VERSION,
            "User-Agent": "ratel-example-mcp-streamable-http/1.0",
        }
        if self.session_id:
            headers["Mcp-Session-Id"] = self.session_id

        body = json.dumps(payload).encode("utf-8")
        req = urllib.request.Request(self.url, data=body, headers=headers, method="POST")
        with urllib.request.urlopen(req, timeout=self.timeout) as resp:
            sid = resp.headers.get("Mcp-Session-Id") or resp.headers.get("mcp-session-id")
            if sid:
                self.session_id = sid
            raw = resp.read()
            ctype = resp.headers.get("Content-Type", "")
            if not expect_response or not raw.strip():
                return {}
            return parse_mcp_response(raw, ctype)

    def _next_id(self) -> int:
        self._req_id += 1
        return self._req_id

    def initialize(self) -> dict[str, Any]:
        """Run the MCP initialize handshake followed by notifications/initialized."""
        with self.spans.start("mcp initialize", kind="client") as span:
            span.set_attributes(
                {
                    "gen_ai.operation.name": "execute_tool",
                    "gen_ai.tool.name": "mcp.initialize",
                    "mcp.method.name": "initialize",
                    "server.address": self._server_address,
                }
            )
            result = self._post(
                {
                    "jsonrpc": "2.0",
                    "id": self._next_id(),
                    "method": "initialize",
                    "params": {
                        "protocolVersion": MCP_PROTOCOL_VERSION,
                        "capabilities": {},
                        "clientInfo": {"name": SERVICE_NAME, "version": "1.0.0"},
                    },
                }
            )
            if "error" in result:
                raise RuntimeError(f"MCP initialize failed: {result['error']}")
            self._post(
                {"jsonrpc": "2.0", "method": "notifications/initialized"},
                expect_response=False,
            )
            init_result = result.get("result", {})
            if isinstance(init_result, dict):
                server_info = init_result.get("serverInfo", {})
                if isinstance(server_info, dict) and server_info.get("name"):
                    span.set_attribute("mcp.server.name", str(server_info["name"]))
            return init_result

    def list_tools(self) -> list[dict[str, Any]]:
        """Discover tools exposed by the remote MCP server."""
        with self.spans.start("mcp tools/list", kind="client") as span:
            span.set_attributes(
                {
                    "gen_ai.operation.name": "execute_tool",
                    "gen_ai.tool.name": "mcp.tools_list",
                    "mcp.method.name": "tools/list",
                    "server.address": self._server_address,
                }
            )
            result = self._post(
                {
                    "jsonrpc": "2.0",
                    "id": self._next_id(),
                    "method": "tools/list",
                    "params": {},
                }
            )
            if "error" in result:
                raise RuntimeError(f"MCP tools/list failed: {result['error']}")
            tools = result.get("result", {}).get("tools", [])
            tool_list = tools if isinstance(tools, list) else []
            span.set_attribute("mcp.tools.count", len(tool_list))
            return tool_list

    def call_tool(self, name: str, arguments: dict[str, Any] | None = None) -> dict[str, Any]:
        """Invoke an allowlisted read-only MCP tool inside a GenAI execute_tool span."""
        if self.allowed_tools is not None and name not in self.allowed_tools:
            raise PermissionError(
                f"Tool {name!r} is not in the read-only allowlist: {sorted(self.allowed_tools)}"
            )
        call_id = f"mcp-call-{self._req_id + 1}"
        args = arguments or {}
        with self.spans.start(f"execute_tool {name}", kind="client") as span:
            span.set_attributes(
                {
                    "gen_ai.operation.name": "execute_tool",
                    "gen_ai.tool.name": name,
                    "gen_ai.tool.call.id": call_id,
                    "gen_ai.tool.call.arguments": json.dumps(args),
                    "mcp.method.name": "tools/call",
                    "server.address": self._server_address,
                }
            )
            result = self._post(
                {
                    "jsonrpc": "2.0",
                    "id": self._next_id(),
                    "method": "tools/call",
                    "params": {"name": name, "arguments": args},
                }
            )
            if "error" in result:
                raise RuntimeError(f"MCP tools/call failed: {result['error']}")
            payload = result.get("result", {})
            if isinstance(payload, dict) and payload.get("isError"):
                raise RuntimeError(f"MCP tool {name!r} returned isError=true: {payload}")
            span.set_attribute("gen_ai.tool.call.result", json.dumps(payload)[:1000])
            return payload


def run_mcp_agent(
    url: str,
    *,
    tool_name: str | None = None,
    tool_args: dict[str, Any] | None = None,
    timeout: float = 15.0,
    spans: _SpanFactory | None = None,
) -> dict[str, Any]:
    """Run a traced MCP discovery and optional read-only tool call session."""
    span_factory = spans or _SpanFactory(None)
    with span_factory.start("invoke_agent mcp-streamable-http-agent") as root:
        root.set_attributes(
            {
                "gen_ai.operation.name": "invoke_agent",
                "gen_ai.agent.name": "mcp-streamable-http-agent",
                "gen_ai.conversation.id": SESSION_ID,
                "user.id": USER_ID,
            }
        )
        try:
            client = StreamableHttpMcpClient(url, spans=span_factory, timeout=timeout)
            init_result = client.initialize()
            tools = client.list_tools()
            tool_names = [t.get("name", "") for t in tools if isinstance(t, dict) and t.get("name")]

            summary: dict[str, Any] = {
                "server": init_result.get("serverInfo", {}),
                "protocol_version": init_result.get("protocolVersion"),
                "session_id": client.session_id,
                "tool_count": len(tool_names),
                "tools_sample": tool_names[:8],
            }
            if tool_name:
                summary["tool_call"] = tool_name
                summary["tool_result"] = client.call_tool(tool_name, tool_args or {})
            return summary
        except Exception as exc:
            root.record_exception(exc)
            if OTEL_AVAILABLE and Status is not None and StatusCode is not None:
                root.set_status(Status(StatusCode.ERROR, str(exc)))
            raise


def start_mock_mcp_server() -> tuple[ThreadingHTTPServer, str]:
    """Start a local stdlib Streamable HTTP MCP mock server for offline tests."""

    class _MockMcpHandler(BaseHTTPRequestHandler):
        def log_message(self, format: str, *args: Any) -> None:
            return

        def do_POST(self) -> None:
            length = int(self.headers.get("Content-Length", "0"))
            raw = self.rfile.read(length) if length > 0 else b"{}"
            req = json.loads(raw.decode("utf-8"))
            method = req.get("method")
            req_id = req.get("id")

            if method == "notifications/initialized":
                self.send_response(202)
                self.end_headers()
                return

            if method == "initialize":
                resp = {
                    "jsonrpc": "2.0",
                    "id": req_id,
                    "result": {
                        "protocolVersion": MCP_PROTOCOL_VERSION,
                        "capabilities": {"tools": {}},
                        "serverInfo": {"name": "mock-mcp-server", "version": "1.0.0"},
                    },
                }
            elif method == "tools/list":
                resp = {
                    "jsonrpc": "2.0",
                    "id": req_id,
                    "result": {
                        "tools": [
                            {"name": "get_ladder", "description": "Read-only ladder standings"},
                            {"name": "list_ladders", "description": "List available ladders"},
                        ]
                    },
                }
            elif method == "tools/call":
                params = req.get("params", {})
                name = params.get("name", "")
                args = params.get("arguments", {})
                resp = {
                    "jsonrpc": "2.0",
                    "id": req_id,
                    "result": {
                        "isError": False,
                        "content": [
                            {
                                "type": "text",
                                "text": json.dumps({"tool": name, "args": args, "status": "ok"}),
                            }
                        ],
                    },
                }
            else:
                resp = {
                    "jsonrpc": "2.0",
                    "id": req_id,
                    "error": {"code": -32601, "message": f"Method not found: {method}"},
                }

            payload = json.dumps(resp).encode("utf-8")
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Mcp-Session-Id", "mock-session-001")
            self.send_header("Content-Length", str(len(payload)))
            self.end_headers()
            self.wfile.write(payload)

    server = ThreadingHTTPServer(("127.0.0.1", 0), _MockMcpHandler)
    port = server.server_address[1]
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    return server, f"http://127.0.0.1:{port}/mcp"


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        description="Trace a remote Streamable HTTP MCP client with OpenTelemetry GenAI spans for Ratel."
    )
    parser.add_argument(
        "--url",
        default=os.environ.get("MCP_SERVER_URL", DEFAULT_MCP_URL),
        help=f"Streamable HTTP MCP endpoint URL (default: {DEFAULT_MCP_URL})",
    )
    parser.add_argument("--tool", default=None, help="Optional allowlisted read-only tool to invoke")
    parser.add_argument("--args", default="{}", help="JSON object of arguments for --tool")
    parser.add_argument("--timeout", type=float, default=15.0, help="HTTP request timeout in seconds")
    parser.add_argument(
        "--mock",
        action="store_true",
        help="Run against a built-in local mock MCP server (no network or Ratel server required)",
    )
    args = parser.parse_args(argv)

    try:
        tool_args = json.loads(args.args)
        if not isinstance(tool_args, dict):
            raise TypeError("--args must decode to a JSON object")
    except (ValueError, TypeError) as exc:
        print(f"Invalid --args JSON: {exc}", file=sys.stderr)
        return 2

    span_factory, provider = build_tracer()
    server: ThreadingHTTPServer | None = None
    target_url = args.url
    tool_name = args.tool
    if args.mock:
        server, target_url = start_mock_mcp_server()
        tool_name = tool_name or "get_ladder"

    try:
        summary = run_mcp_agent(
            target_url,
            tool_name=tool_name,
            tool_args=tool_args,
            timeout=args.timeout,
            spans=span_factory,
        )
    except (urllib.error.URLError, RuntimeError, PermissionError) as exc:
        print(f"MCP telemetry run failed: {exc}", file=sys.stderr)
        return 1
    finally:
        if server is not None:
            server.shutdown()
            server.server_close()
        if provider is not None:
            provider.shutdown()

    print(json.dumps(summary, indent=2))
    if provider is not None:
        base_url = os.environ.get("RATEL_BASE_URL", DEFAULT_RATEL_URL).rstrip("/")
        print(f"Sent the trace to {base_url}.", file=sys.stderr)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
