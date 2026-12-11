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

**One row for each concept.** `project_attribute_mappings` has one row per project and concept. Two
concepts exist:

- `session`: a list of keys, the first key first.
- `decision`: what a filter, a rerank or a guardrail of the agent did with a list of items, for a
  project that does not send `ratel.decision.*`. One list of keys cannot say this, so a decision has a
  name and one key for each field: `input`, `kept`, `removed`, `unsure`, `threshold`, `duration_ms`,
  `skipped`, `timeout` and `error`. At least one field must show that a decision took place. `decisions`
  holds them, at most five for a project, and `keys` lists the same keys. The rule above stays: it
  names keys, and has no expression.

**A session is applied at ingest, and the answer is stored. A decision is applied at each read.** A
session decides which traces belong together, and the ledger is built on it. A decision changes no
figure: the session replay reads it from the attributes that the spans already have. So its mapping
needs no new column on a span and no rebuild, and a change shows at once on the stored traces. The
rest of this section is about the session.

**The session.** Every path that stores spans reads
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

**A session change applies to the traces that arrive after it.** There is no backfill and no rebuild.

**A decision on the root has no start, and Ratel does not invent one.** Most projects that need this
mapping put totals on the root span. `after_tool` names the tool whose call the step follows. With no
such call in the turn, the step goes at the end of the turn. With several, it goes after the last one.
The inspector and `get_session` say that the time is not in the trace, and why the step is there. When
the keys are on a span of their own, the step has the real time.

**On one span, `ratel.decision.*` wins over a decision mapping.** This is the one exception to the
order above. No framework sets these keys on its own, and they can carry each item.

**What the trace does not say is absent.** A field with no key, or a key with no value, is not zero.
One of kept and removed is worked out only from what came in and the other. A raised `skipped`,
`timeout` or `error` wins over counts that removed nothing, so a decision that did not run never reads
as one that kept everything.

**An agent changes it, and the console has no page for it.** `get_attribute_mapping` reads and
previews, and `change_attribute_mapping` sets and removes (organization admins, and a full-access
project key where `SessionPort.keysActAsAdmin` says so). The Ratel agent asks a person for approval.

## Consequences

- With no mapping nothing changes. Removing the mapping is the off switch.
- The readers of decisions move to ClickHouse with the other replay reads (ADR-0025, stage 5). The
  attributes are in both stores.
- PII Redaction does not change a number, so a decision reads the same with it on.
- A new concept adds its name to `ATTRIBUTE_CONCEPTS`, reads its keys where ingest resolves it, and
  needs a preview of its own.
- Events that the Ratel SDK sends (`/v1/events`) carry the session id of the SDK. The mapping does
  not change them. A project that sends both links them only when both ids are the same.
- A trace that Kafka or the ingest queue holds during a change is read with the mapping of the
  moment it is stored. A Kafka replay reads old exports with the mapping of today.
- OTLP integers become JavaScript numbers at decode. An id of more than 15 digits must be sent as
  text.
