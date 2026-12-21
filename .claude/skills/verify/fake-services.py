"""
A local stand-in for the Anthropic Messages API and the Slack Web API, for `verify.sh --investigation`.
No real key and no real workspace: the app talks to this server only (ANTHROPIC_BASE_URL, SLACK_URL).

- POST /v1/messages: a call without tools is the event triage's cheap model and answers
  "INVESTIGATE: ...". A call with tools and no tool result yet opens a card with notify_team. A call
  after the tool result gives the finding. Every other caller (other features) gets a short text.
- POST /api/<method>: chat.postMessage answers ok with a new ts; any other method answers ok.
- GET /_slack: what Slack received, as JSON lines of {method, channel, thread_ts, ts, text}.

    python3 fake-services.py <port> <slack-log-file>
"""
import json
import sys
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs

PORT = int(sys.argv[1])
SLACK_LOG = sys.argv[2]
FINDING = (
    "The alert fired because trace volume over the day is above its threshold of 1: "
    "the seeded Site Copilot traffic. No tool failure stands out. I opened one card for the team."
)
counter = {"ts": 0}


def message(model, content, stop):
    return {
        "id": f"msg_verify_{time.time_ns()}",
        "type": "message",
        "role": "assistant",
        "model": model,
        "content": content,
        "stop_reason": stop,
        "stop_sequence": None,
        "usage": {"input_tokens": 50, "output_tokens": 20},
    }


def answer(body):
    model = body.get("model", "claude")
    tools = [tool.get("name") for tool in body.get("tools") or []]
    flat = json.dumps(body.get("messages", []))
    if not tools:
        if "events" in flat or "alert" in flat:
            return message(model, [{"type": "text", "text": "INVESTIGATE: an alert fired; check its traces."}], "end_turn")
        return message(model, [{"type": "text", "text": "verify"}], "end_turn")
    if "tool_result" not in flat and "notify_team" in tools:
        card = {
            "title": "Trace volume alert fired",
            "summary": "The verify alert on trace volume fired on the seeded traffic.",
            "severity": "medium",
            "evidence": [{"label": "Rule", "value": "Verify: traces above 1 over a day"}],
            "dedupeKey": "verify:alert-investigation",
        }
        return message(model, [{"type": "tool_use", "id": "toolu_verify_1", "name": "notify_team", "input": card}], "tool_use")
    return message(model, [{"type": "text", "text": FINDING}], "end_turn")


class Handler(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def send(self, payload):
        data = json.dumps(payload).encode()
        self.send_response(200)
        self.send_header("content-type", "application/json")
        self.send_header("content-length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self):
        if self.path == "/_slack":
            try:
                with open(SLACK_LOG) as log:
                    lines = [json.loads(line) for line in log if line.strip()]
            except FileNotFoundError:
                lines = []
            return self.send(lines)
        self.send({"ok": True})

    def do_POST(self):
        raw = self.rfile.read(int(self.headers.get("content-length") or 0)).decode()
        if self.path.endswith("/messages"):
            return self.send(answer(json.loads(raw or "{}")))
        if self.path.startswith("/api/"):
            method = self.path[len("/api/"):]
            params = {key: values[0] for key, values in parse_qs(raw).items()}
            if method == "chat.postMessage":
                counter["ts"] += 1
                ts = f"1700000000.{counter['ts']:06d}"
                with open(SLACK_LOG, "a") as log:
                    log.write(json.dumps({
                        "method": method,
                        "channel": params.get("channel"),
                        "thread_ts": params.get("thread_ts"),
                        "ts": ts,
                        "text": params.get("text"),
                    }) + "\n")
                return self.send({"ok": True, "channel": params.get("channel"), "ts": ts})
            return self.send({"ok": True})
        self.send({"ok": True})


ThreadingHTTPServer(("127.0.0.1", PORT), Handler).serve_forever()
