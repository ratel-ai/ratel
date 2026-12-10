# 26. A project can name the attribute keys of a concept

## Status

Accepted.

## Context

Ratel detects concepts in spans: the session, the user, the agent, the tool, the intent. It reads
each one from the OpenTelemetry GenAI key, then from the keys of the frameworks it knows. Some
projects send their id under a key of their own, for example `order_ref`, and cannot or do not want
to send the OpenTelemetry key. A framework can also set the standard key on its own, with an id that
is not the one the project means.

## Decision

**The order, for every concept that Ratel detects:**

1. the project's own keys (its attribute mapping);
2. the OpenTelemetry key;
3. the keys of the known frameworks, and then a coarser source when the concept has one (the MCP
   transport session, for the session).

A person chose the mapping, and a framework can set the other keys automatically. So the mapping wins.

**A mapping names attribute keys, and nothing more.** It has no expression, no pattern and no
detection rule. One to three keys in priority order, and the first key that has a value wins. A key
that names a credential, message content or a location is refused, and so is a `gen_ai.*` or
`ratel.*` key, which has its own rules.

**One shape for each concept.** `project_attribute_mappings` has one row per project and concept,
with its keys. `session` is the only concept today.

**The mapping is applied at ingest, and the answer is stored.** Every path that stores spans reads
it through `ingest/span-enrichment.ts`, from a cache of one minute per process. A failed read never
stops an export. The process keeps the last mapping it knows, logs the failure and reads again after
5 seconds, because a trace stored under the wrong session is never rebuilt. A process that knows no
mapping of the project yet stores the spans with the standard keys. `otel_spans.session_key_rank`
says which key of the mapping gave a span its session. So the trace summary and the session of a run
choose the project's key over another span's standard id without the mapping, and in any order of the
exports.

**Postgres chooses the session, and ClickHouse holds the answer (ADR-0025).** Only the summary sweep,
the session of a run and the preview read `session_key_rank`, and all three read Postgres. So the
column has no copy in ClickHouse. The direct write, the backfill and RQL take the session ids that
Postgres chose.

**PII Redaction handles a mapped key as a session id (ADR-0024).** Ingest reads the mapping before
the redaction. Personal data under a mapped key becomes one long token for each value, as under
`gen_ai.conversation.id`, in every mask style. Two emails stay two sessions. Before the mapping
exists, the key is an ordinary attribute, and its stored value can be a label such as `[EMAIL]`. The
preview reads the stored values, so it warns (`masked_values`) that its counts are not reliable.

**A change applies to the traces that arrive after it.** There is no backfill and no rebuild.

**An agent changes it, and the console has no page for it.** `get_attribute_mapping` reads and
previews, and `change_attribute_mapping` sets and removes (organization admins, and a full-access
project key where `SessionPort.keysActAsAdmin` says so). The Ratel agent asks a person for approval.

## Consequences

- With no mapping nothing changes. Removing the mapping is the off switch.
- A new concept adds its name to `ATTRIBUTE_CONCEPTS`, reads its keys where ingest resolves it, and
  needs a preview of its own.
- Events that the Ratel SDK sends (`/v1/events`) carry the session id of the SDK. The mapping does
  not change them. A project that sends both links them only when both ids are the same.
- A trace that Kafka or the ingest queue holds during a change is read with the mapping of the
  moment it is stored. A Kafka replay reads old exports with the mapping of today.
- OTLP integers become JavaScript numbers at decode. An id of more than 15 digits must be sent as
  text.
