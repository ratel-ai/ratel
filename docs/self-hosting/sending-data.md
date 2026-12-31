# Sending data to a self-hosted Ratel

This guide tells you how to send your agent's traces, logs, SDK events and catalogs to your own
Ratel install. It also tells you which attributes unlock which pages. Everything here works on
the open-source edition, with no Ratel Cloud account.

In the examples, `$RATEL_URL` is the address of your install (the `BASE_URL` it runs with, for
example `http://localhost:3000`) and `$RATEL_API_KEY` is a project key.

- [1. Get a key and check the path](#1-get-a-key-and-check-the-path)
- [2. Endpoints](#2-endpoints)
- [3. Traces](#3-traces)
- [4. gRPC, and sending to Ratel and another backend](#4-grpc-and-sending-to-ratel-and-another-backend)
- [5. Logs](#5-logs)
- [6. SDK events](#6-sdk-events)
- [7. Catalog and skills](#7-catalog-and-skills)
- [Attributes each reading needs](#attributes-each-reading-needs)
- [Filter and group by your own attributes](#filter-and-group-by-your-own-attributes)
- [8. Load past traces from a file](#8-load-past-traces-from-a-file)
- [9. Examples](#9-examples)
- [10. When something does not arrive](#10-when-something-does-not-arrive)

## 1. Get a key and check the path

1. Open your project in the console. A new project gets a key when you create it. To make
   another, open **Settings › API keys**.
2. Pick the access the key needs:

   | Access | Can do | Where to keep it |
   | --- | --- | --- |
   | Full access | Everything a key can do | Server side only |
   | Read-only | Reads the catalog, skills, jobs and the intent graph | Server side only |
   | Ingest only (`rtl_pub_…`) | Sends traces, logs and events. Reads nothing | Safe inside an app |

3. On the project's Overview, click **Send a test** on the traces card. Ratel sends one model-call span to
   `$RATEL_URL/v1/traces` over HTTP, with a short-lived key that it revokes right after. A
   success proves that the address and the proxy in front of Ratel work. A failure tells you
   the status or network error it got.

The Overview updates by itself, without a reload, a few seconds after the first data arrives.

Every request sends the key as `Authorization: Bearer $RATEL_API_KEY`. The project is the key's
project: there is no project id in the URL.

## 2. Endpoints

| What | Method and path | Key scope | Body |
| --- | --- | --- | --- |
| Traces | `POST /v1/traces` (also `/api/v1/traces`) | `ingest:traces` | OTLP/HTTP, protobuf or JSON |
| Logs | `POST /v1/logs` (also `/api/v1/logs`) | `ingest:logs` | OTLP/HTTP, protobuf or JSON |
| SDK events | `POST /api/v1/events` | `ingest:events` | `{ "events": [...] }`, JSON |
| Tool catalog | `PUT /api/v1/catalog/snapshot` | `catalog:write` | `{ "source_id", "tools": [...] }`, JSON |
| Skills | `POST /api/v1/skills` | `skills:write` | One skill, JSON |

Limits:

- A request body is at most 4,000,000 bytes. A `Content-Encoding: gzip` (or `deflate`) body is
  accepted and may inflate to 16 MB.
- One trace export holds at most 5,000 spans. One events request holds at most 5,000 events.
  One catalog snapshot holds at most 5,000 tools.
- Ratel takes OTLP over **HTTP only**. For gRPC, put the collector in front (section 4).
- An accepted export answers `202`.

You do not need Kafka. By default Ratel stores each request while it answers. A busy install can
turn on the Postgres ingest queue, which keeps the body and lets the worker store it:
see [ADR 0009](../adr/0009-queued-ingest.md). If you run Kafka, Ratel can use it as the ingest
queue instead: see [Kafka as the ingest queue](kafka.md). With it on, the answers differ
(an accepted request is `202` with no counts, and `503` when Kafka is unreachable).

## 3. Traces

### An app that already runs OpenTelemetry

Set the two standard OTLP variables. You need no Ratel package:

```sh
export OTEL_EXPORTER_OTLP_ENDPOINT="$RATEL_URL"
export OTEL_EXPORTER_OTLP_HEADERS="Authorization=Bearer%20$RATEL_API_KEY"
export OTEL_EXPORTER_OTLP_PROTOCOL=http/protobuf
```

The exporter adds `/v1/traces` (and `/v1/logs`) to the address itself. Write the space after
`Bearer` as `%20`: the OTel specification URL-decodes this variable.

Any instrumentation that writes GenAI spans works. Ratel reads the OpenTelemetry GenAI semantic
conventions, OpenInference, OpenLLMetry (Traceloop), LangSmith and Langfuse keys, the Vercel AI
SDK, Mastra and Logfire (Pydantic AI).

### Codex CLI

Codex CLI puts no `gen_ai.*` key on its spans. It records each model response and each tool run
as a `codex.*` event on them. Ratel reads these events from the trace export:

- each `codex.sse_event` with `event.kind` = `response.completed` becomes a model call, with the
  model, the input, output, cached and reasoning tokens, and the time to first token;
- each `codex.tool_result` becomes a tool call, with the tool name, its duration and an error
  status when it failed, under the model call before it;
- `conversation.id` becomes the session.

Point Codex's trace exporter at `/v1/traces`, in `~/.codex/config.toml`:

```toml
[otel]
trace_exporter = { otlp-http = { endpoint = "$RATEL_URL/v1/traces", protocol = "binary", headers = { "Authorization" = "Bearer $RATEL_API_KEY" } } }
```

Write the address and the key into the file: Codex does not read `$RATEL_URL` there.

- Send the traces. Codex's log export (`exporter`, the `codex.*` log records) adds nothing: Ratel
  drops those records (section 5), and the trace export carries the same events.
- Codex's own spans (`fs.read_file`, `auth` and the like) are stored too, as plain spans of the
  trace.
- The trace events carry no prompt, tool arguments or tool output, so Codex calls have no content
  for intents and the context breakdown.

### TypeScript, Python, curl

The console's setup snippets (Overview, and **Settings › API keys**) have a tab for each, with
this install's address filled in:

- **TypeScript**: `RatelSpanProcessor` from `@ratel-ai/sdk/otel` (`npm install @ratel-ai/sdk`,
  0.16.0 or later), added to your own `NodeSDK`. It forwards only `gen_ai.*` and `ratel.*` spans.
  The SDK has no default address: pass `endpoint: "$RATEL_URL/v1/traces"`, or set
  `RATEL_BASE_URL=$RATEL_URL/api/v1` (the API root). With neither, it throws an error
  that names `RATEL_BASE_URL` and sends nothing. `@ratel-ai/cloud-sdk` is deprecated: do not
  install it.
- **Python**: the OpenTelemetry SDK with `opentelemetry-exporter-otlp-proto-http`, pointed at
  `$RATEL_URL/v1/traces` with the key in its headers.
- **curl**: one span, to check a key with nothing installed.

```sh
NOW=$(date +%s)000000000
curl -X POST "$RATEL_URL/v1/traces" \
  -H "Authorization: Bearer $RATEL_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{ "resourceSpans": [{
        "resource": { "attributes": [
          { "key": "service.name", "value": { "stringValue": "my-agent" } } ] },
        "scopeSpans": [{ "spans": [{
          "traceId": "0123456789abcdef0123456789abcdef",
          "spanId": "0123456789abcdef", "name": "chat", "kind": 3,
          "startTimeUnixNano": "'"$NOW"'", "endTimeUnixNano": "'"$NOW"'",
          "attributes": [
            { "key": "gen_ai.operation.name", "value": { "stringValue": "chat" } },
            { "key": "gen_ai.request.model", "value": { "stringValue": "claude-sonnet-4-6" } },
            { "key": "gen_ai.usage.input_tokens", "value": { "intValue": "1200" } },
            { "key": "gen_ai.usage.output_tokens", "value": { "intValue": "180" } } ] }] }] }] }'
```

`service.name` groups the traces on the dashboard. Use the project's slug, or your agent's name.

## 4. gRPC, and sending to Ratel and another backend

[`deploy/otel-collector.yaml`](../../deploy/otel-collector.yaml) is an OpenTelemetry Collector
config. It receives OTLP over gRPC (port 4317) and HTTP (port 4318), and forwards traces and logs
to Ratel over HTTP with your key. Use it when:

- a tool only speaks gRPC, or
- your agent already sends to another backend (Langfuse, Phoenix, Jaeger…) and Ratel must get a
  copy too.

To run it next to the bundled Ratel:

```sh
RATEL_API_KEY=rtl_... docker compose -f docker-compose.yml -f docker-compose.collector.yml up -d
```

Then point your app at `http://localhost:4317` (gRPC) or `http://localhost:4318` (HTTP). The app
needs no key: the collector adds it. Both ports listen on `127.0.0.1` only. For a Ratel at another
address, set `RATEL_ENDPOINT` to its base address (no path), for example
`RATEL_ENDPOINT=https://ratel.example.com`.

**Fan-out.** To send the same data to Ratel and another backend, add a second exporter and list
both in the pipelines. The config has this example in its comments:

```yaml
exporters:
  otlphttp/ratel:
    endpoint: ${env:RATEL_ENDPOINT:-http://web:3000}
    headers:
      Authorization: Bearer ${env:RATEL_API_KEY}
  otlphttp/langfuse:
    endpoint: https://cloud.langfuse.com/api/public/otel
    headers:
      Authorization: Basic ${env:LANGFUSE_AUTH}

service:
  pipelines:
    traces:
      receivers: [otlp]
      processors: [batch]
      exporters: [otlphttp/ratel, otlphttp/langfuse]
```

## 5. Logs

`POST /v1/logs` takes OTLP log records. Ratel keeps two kinds and counts the others as dropped
(the request still answers `202`, so general app logs do no harm):

- GenAI message events, which carry a model call's messages: `gen_ai.client.inference.operation.details`,
  `gen_ai.system.message`, `gen_ai.user.message`, `gen_ai.assistant.message`,
  `gen_ai.tool.message` and `gen_ai.choice`. Content capture (below) turns these on in most
  instrumentations.
- Ratel events: any record whose event name starts with `ratel.`.

The event name is the record's `eventName`, or its `event.name` attribute. With the OTel
variables of section 3, logs go to the right place with no more setup.

```sh
curl -X POST "$RATEL_URL/v1/logs" \
  -H "Authorization: Bearer $RATEL_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{ "resourceLogs": [{ "scopeLogs": [{ "logRecords": [{
        "timeUnixNano": "'"$(date +%s)000000000"'",
        "eventName": "gen_ai.user.message",
        "traceId": "0123456789abcdef0123456789abcdef",
        "spanId": "0123456789abcdef",
        "body": { "kvlistValue": { "values": [
          { "key": "content", "value": { "stringValue": "Where is my order?" } } ] } } }] }] }] }'
```

The answer counts what was kept (`accepted`) and what was dropped (`dropped`).

## 6. SDK events

The Ratel SDKs (`@ratel-ai/sdk`, `ratel-ai`) send their runtime events here: searches, tool
calls, skill runs and turns. You do not write these by hand. To check a key, one tool call:

```sh
curl -X POST "$RATEL_URL/api/v1/events" \
  -H "Authorization: Bearer $RATEL_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{ "events": [{ "v": 1, "ts": '"$(date +%s)000"', "session_id": "check-1",
        "type": "invoke_end", "tool_id": "get_order", "took_ms": 120 }] }'
```

Each event is checked alone: a bad one is listed in `rejected` and does not stop the others.

## 7. Catalog and skills

**Tool catalog.** A full snapshot of one source's tools replaces the last one from that source.
The SDKs send it for you. By hand:

```sh
curl -X PUT "$RATEL_URL/api/v1/catalog/snapshot" \
  -H "Authorization: Bearer $RATEL_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{ "source_id": "my-agent", "tools": [
        { "name": "get_order", "description": "Look up an order by its id",
          "input_schema": { "type": "object", "properties": { "id": { "type": "string" } } } } ] }'
```

**Skills.** One skill per request. It starts as a draft unless you send `"status": "published"`:

```sh
curl -X POST "$RATEL_URL/api/v1/skills" \
  -H "Authorization: Bearer $RATEL_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{ "name": "refund-an-order", "description": "Refund a delivered order",
        "body": "1. Find the order with get_order.\n2. Check it was delivered.\n3. Refund it." }'
```

These two need a Full access key (or a custom key with `catalog:write` or `skills:write`).

## Attributes each reading needs

Spans alone give runs, durations and errors. The pages below need more. Agent health shows, per
project, which of these it receives and how to send the ones that are missing.

| Send this | On which span | It unlocks |
| --- | --- | --- |
| A model call: `gen_ai.operation.name` = `chat` (or another model operation), with `gen_ai.request.model`, `gen_ai.usage.input_tokens` and `gen_ai.usage.output_tokens` | One span per model call | Model calls, tokens and cost. Without it the Overview says that spans arrived but none is a model call |
| A tool call: `gen_ai.operation.name` = `execute_tool`, with `gen_ai.tool.name` | One span per tool call, under the model call | Agent health, tasks and issues: everything there starts from tool calls |
| Session: `gen_ai.conversation.id` (also read: `session.id`, `langfuse.session.id`, AI SDK and Mastra metadata `sessionId`, Traceloop `session_id`). Your own key, for example `order_ref`, works too: see [Use your own session key](#use-your-own-session-key) | Any span of the run, or the resource. The root is best: its id wins. Else the first span of the trace that has one gives the run its session, in whichever order the spans arrive | Which runs belong to one conversation, and sessions in Traces |
| End user: `user.id` (also read: `enduser.id`, `langfuse.user.id`, AI SDK and Mastra metadata `userId`, Mastra `resourceId`, Traceloop `user_id`) | Any span of the run, or the resource | Patterns per user, and the user filter |
| Content capture: `OTEL_INSTRUMENTATION_GENAI_CAPTURE_MESSAGE_CONTENT=SPAN_AND_EVENT` (or `true`). AI SDK: `recordInputs` and `recordOutputs`. OpenInference: leave `OPENINFERENCE_HIDE_INPUTS` and `OPENINFERENCE_HIDE_OUTPUTS` unset | The instrumentation sets it on model and tool spans | Intents, empty tool results, and the user's ask behind task names and missing tools |
| Tool definitions: `gen_ai.tool.definitions` (the tools offered, as JSON) | Each model call span | Tools offered to the model but never used |
| One trace per request: a root span around each request, with `gen_ai.operation.name` = `invoke_agent`, `invoke_workflow` or another `invoke_*` entry point (for example `invoke_runner`). Below an HTTP server span, mark the outermost invocation with `gen_ai.agent.invocation.root` = `true` | The root of each run | Exact runs. Without it, calls that share a session are grouped by quiet gaps. A run that calls no tool is in Sessions and Tasks too |
| Agent or workflow name: `gen_ai.agent.name` (also read for a run: `gen_ai.workflow.name`) | The `invoke_*` root, or every tool span | Which agent made each call, the agent pages, and the task of a run that calls no tool |
| Run outcome: `ratel.run.outcome` = `ok` or `error` (an error status counts too) | The root of each run | Failed runs, and failures per release |
| Decision: `ratel.decision.name`, with counts: see [Show what a filter decided](#show-what-a-filter-decided) | A span of its own for each decision | A Decision step in the session replay: what came in, what was removed and what was kept |
| Argument hash: `ratel.tool.arg_hash` (or send `gen_ai.tool.call.arguments`: Ratel hashes them at ingest and does not store them) | Each tool span | Repeated identical calls |

Location on the map widget comes from other attributes: see [Geography](../geography.md).

### Show what a filter decided

An agent often filters a list before the model sees it: a relevance check, a rerank with a cut-off, a
guardrail. Send one span for each of these decisions, with its real start and end. The session replay
then shows it as a step, between the tool call and the next model call.

| Attribute | Type | Meaning |
| --- | --- | --- |
| `ratel.decision.name` | string, required | What was decided, for example `book_relevance`. This attribute makes the span a decision |
| `ratel.decision.outcome` | string | `applied`, `skipped`, `timeout` or `error`. A span with an error status and no outcome is an `error` |
| `ratel.decision.input_count` | int | The items that came in |
| `ratel.decision.kept_count` | int | The items that stayed, the unsure ones included |
| `ratel.decision.removed_count` | int | The items that were taken out |
| `ratel.decision.unsure_count` | int | The kept items that the check was not sure about |
| `ratel.decision.threshold` | double | The cut-off |
| `gen_ai.request.model`, `gen_ai.provider.name` | string | The model that decided |

- Name the span `decide <name>`. Put it under the `execute_tool` span whose results it filters, or
  under the run's root.
- Do not set `gen_ai.operation.name` on it. A decision is not a model call, so Ratel does not count its
  tokens or its cost. When a language model decides, send that call as a `chat` span under the decision.
- Leave out a number that you do not have. Ratel shows it as not sent, never as 0.
- To show each item, add a span event `ratel.decision.item` for each one, with
  `ratel.decision.item.id` (your own id), `ratel.decision.item.verdict` (`keep`, `remove` or `unsure`)
  and `ratel.decision.item.probability` (0 to 1). Ratel shows at most 100. Never send the text of an
  item.

#### Use your own decision attributes

When your spans already say what a filter did, under names of your own, you do not have to change
them. Tell an agent that is connected to the Ratel MCP server, or the Ratel agent, which key holds
what: "show our relevance filter in the replay: `desk.seen` came in, `desk.out` was removed, after the
tool `search_books`". The agent previews the mapping on your stored traces
(`get_attribute_mapping`), then sets it (`change_attribute_mapping`). Only an organization admin can set
it, as for [a session key](#use-your-own-session-key).

| Field | The key holds |
| --- | --- |
| `input`, `kept`, `removed`, `unsure` | A count of items |
| `skipped`, `timeout`, `error` | How many times the decision ended that way, or a boolean |
| `threshold` | The cut-off |
| `duration_ms` | How long it took, in milliseconds |
| `after_tool` | Not a key: the name of the tool whose results the decision filters |

- Map only the fields that you send. At least one must be a count, or `skipped`, `timeout` or `error`.
- The keys can be on a span of their own. Then the step has the span's real time.
- The keys can be on the root span of the run. A root does not say when the decision ran, so the step
  goes after the call of `after_tool`, and the inspector says so. With no such call, it goes at the end
  of the turn. With several, it goes after the last one. To get the real time, send a span of its own.
- A change applies at once, to the stored traces too. A project maps up to five decisions.
- A key of the mapping is an attribute of a span, not of the resource.

### Use your own session key

When your spans carry the session id under an attribute of your own, tell an agent that is connected
to the Ratel MCP server, or the Ratel agent: "use `order_ref` as the session id". The agent previews
the key on your stored traces (`get_attribute_mapping`), then sets it (`change_attribute_mapping`).
Only an organization admin can set it. On a self-hosted install, a project API key with full access
acts as the admin. The Ratel agent asks for your approval first.

- Your key wins over `gen_ai.conversation.id` and the other keys in the table, on the whole trace.
  Traces without your key keep the standard ones. You can name up to three keys, in priority order.
- The key can be on any span of the run, or on the resource. A number or a boolean is read as text.
  Send an id of more than 15 digits as text.
- A change applies to the traces that arrive after it, and can take one minute. Stored traces do not
  change.
- Events that the Ratel SDK sends keep the session id of the SDK.
- With [PII Redaction](../pii-redaction.md) on, a value that holds personal data becomes one token for
  each value. Each session stays its own session.

## Filter and group by your own attributes

Ratel records the name of each scalar attribute that your spans and resources carry, such as
`app.tier`. It calls them trace properties. To filter and group traces by one, index it in
**Settings › General › Trace properties**. Ratel then keeps its value on each trace and fills the
stored traces.

Ratel indexes the standard properties (user, session, environment, model, service, organization and
release) by itself. They do not count to the limit below.

`MAX_INDEXED_PROPERTIES_PER_PROJECT` sets how many properties of its own each project may index. The
default is 20. To change it, set it in the install's `.env` and run `docker compose up -d --wait`:

```sh
MAX_INDEXED_PROPERTIES_PER_PROJECT=40
```

- It is a whole number of 0 or more. With another value the app does not start.
- `0` turns the indexing of your own properties off.
- If you lower it below what a project indexes, the indexed ones keep working. The project can index
  a new one only after it stops enough of them.
- In a config file (`CONFIG_PATH`), the key is `ingest.maxIndexedPropertiesPerProject`.

Each indexed property adds its values to one shared database index. A property with a new value on
almost every trace, such as a request id, makes that index grow the most.

The Trace properties section shows how many are used, for example "12 of 20 indexed". At the limit
it says what to do before you try, and so do the dashboard forms, Explore and the MCP tool
`list_trace_properties`.

## Tie each trace to its commit

With a linked GitHub repository, Ratel records the commit that produced each trace. Settings ›
Repositories shows, for each repository, how many traces of the last 7 days have one and where it
came from. Ratel takes the first of these that a trace gives:

1. **The commit itself.** Send `vcs.ref.head.revision` (7 to 40 hex characters) on the resource,
   for example `OTEL_RESOURCE_ATTRIBUTES=vcs.ref.head.revision=$GIT_SHA`. This is sure.
2. **A release tag.** Send `service.version` (for example `1.4.2`) and tag each release in the
   repository (`v1.4.2`, `1.4.2` or `app@1.4.2`). Ratel takes the tag's commit. Use this for a
   desktop or CLI app: its users run old builds, so a version with no tag stays unknown.
3. **A GitHub deployment.** A successful deployment of the same environment
   (`deployment.environment.name`) before the trace.
4. **A guess from time.** The newest push to the default branch before the trace. The page marks
   these as guessed.

## 8. Load past traces from a file

`otlp:replay` sends OTLP files to any install over HTTP, as an app's exporter would. Use it to
bring in traces you exported or captured before:

```sh
pnpm --filter @ratel/platform otlp:replay traces.ndjson --key "$RATEL_API_KEY" --url "$RATEL_URL"
```

- It reads OTLP/JSON (`.json`, `.ndjson`, `.jsonl`: one export request, a JSON array of them, or
  one per line, as the Collector's file exporter writes) and OTLP/protobuf trace bodies (`.pb`).
  Each file may be gzipped (`.gz`). A folder is read in file-name order.
- It cuts JSON into requests under the limits (1,000 spans per request by default, `--max-spans`
  to change it). A protobuf body goes as it is.
- Spans go to `/v1/traces`, log records to `/v1/logs`. The key may also come from `RATEL_API_KEY`.
- Spans keep the times they have in the file. The trace lists show the last 30 days at most, so
  older traces are stored but do not show in the lists. Open one by its id:
  `$RATEL_URL/project/<project id>/traces/<trace id>`.

The script is [`web/scripts/otlp-replay.mts`](../../web/scripts/otlp-replay.mts). To try it,
replay one of the captured fixtures, for example
`web/src/lib/ingest/otlp/__fixtures__/real/mastra`.

## 9. Examples

[`examples/`](../../examples/) has example agents per framework, each set up to send to a local
install.

## 10. When something does not arrive

| You see | Check |
| --- | --- |
| `401` | The key is wrong, revoked or expired, or a proxy drops the `Authorization` header |
| `403` | The key has no scope for this route (section 2) |
| `404` or `405` | The address points at another app, or the proxy does not pass `/v1/traces` through |
| `413` | The body is over 4 MB, or the proxy has a lower limit. Send smaller batches |
| `415` | The `Content-Type` is not `application/json` or `application/x-protobuf` |
| Spans arrive, but no cost or tokens | No span has the model call attributes (see the table above) |
| Logs answer `202` with `dropped` | Those records are not GenAI message events or `ratel.*` events (section 5) |

**Send a test** on the traces card of the Overview runs the same request from the server and
names the failure it gets.
