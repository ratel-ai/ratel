# 12. Trace properties: key names per project, values in one jsonb column

## Status

Accepted. On for every deployment. Amended: spans store the values of the
scalar keys the sender set, instrumentation and content-named keys included; indexing adds the trace-level rollup that filters and group-bys need.

Amended 2026-12-10: in ClickHouse ([ADR-0025](0025-telemetry-in-clickhouse.md)) the values are a
`Map(String, String)` column (`attributes`, `properties`); `spans` also keeps the attributes as JSON
text, because a string map loses the value types. The key names per project stay in Postgres.

## Context

Customers send their own span and resource attributes (an organization id, a plan, a release) and
want to read them on a span, and to filter and group traces by them. Two things are needed: which
keys a project sends, and the value of chosen keys on each trace, in a structure that serves every
project with no index per project or per key and no DDL at run time. Until that amendment, ingest kept
only `gen_ai.*`, `ratel.*` and a few safe keys in `otel_spans.attributes`, so the value of a key of
the customer's own could be read nowhere until a person indexed it, and only the raw store (30
days) held it before.

A property is **detected** when ingest saw its key name, and **indexed** when Ratel stores its
values, so that it works in a filter, a group-by and RQL. **Standard** properties (a curated list
in code: user, session, environment, model, service, organization, release, and the keys of the
instrumentation conventions ingest reads) are indexed at first sight, outside any limit. A property
of the customer's own (source **user**) is indexed by a person, up to a limit per project.

## Decision

**Key names: `trace_property_keys`.** One row per project and name: state (`detected` or
`indexed`), source (`standard` or `user`), first and last sight, an approximate count, and when
the values started to be stored. Ingest records the scalar keys of each export that are not
`gen_ai.*`, `ratel.*`, instrumentation, content, a credential or a location, at most 200 keys of
the user's own per project and 100 characters per key. A name of the user's own has only ASCII
letters, digits, `_`, `.` and `-`, and is never a reserved object key (`__proto__`,
`constructor`, `prototype`); ingest records no other key. A standard key is recorded under its
canonical name. One write per export at most, and none for keys this process wrote in the last
hour; the indexed names are read once a minute per project.

**Span values: the sender's own keys in `otel_spans.attributes`.** Ingest keeps each
scalar span and resource attribute the sender set (`isKeptAttributeKey` in
`lib/ingest/properties/keys.ts`), the span's value over its resource's, a string cut to 256
characters. That includes instrumentation keys (`otel.`, `process.`, `telemetry.`, `ai.`, `llm.`,
`traceloop.`, `openinference.`, `langfuse.`, `logfire.`, `mastra.`, `mcp.`, `gcp.vertex.agent.`,
`input.`, `output.`), because they often carry useful data, and keys that name content
(`isContentNamedKey`: a last segment such as `prompt`, `messages` or `input`, the OpenInference
`input.*` / `output.*` values), because many senders do not use the Ratel SDK and their content is
only in plain attributes. Content keys follow the project's content-capture setting, as `gen_ai.*`
content does: that setting is the sender's capture switch (the OTel GenAI capture variable, the AI
SDK's `recordInputs` / `recordOutputs`, an OpenInference mask), so Ratel stores the content a
project sends and has no server-side switch of its own. An invalid or reserved name, a non-scalar
value, a credential key and a location key (`geo.*`, an address, an IP, a latitude or a longitude,
and the address and coordinate keys a project names for its location, `lib/ingest/geo`) are still
dropped. `gen_ai.*` and `ratel.*` keys keep their own rules. The 16 KiB bound of the row keeps
Ratel's own keys first, then the kept tool content, then the sender's keys, and of these the
content-named keys last: the bound drops them first. Every project stores them, with no switch.
Which keys a person can index does not change (`detectPropertyKeys`): never instrumentation or
content keys.

A select reads every stored key with no index: RQL `attributes['key']`, `get_span`,
`list_attribute_keys` and the step inspector. A filter or a group-by on a key a person can index
(`isCustomAttributeKey`) does not: RQL refuses a `WHERE`, `GROUP BY` or `HAVING` on
`attributes['key']` of such a key with the fix (index it, then read `properties['key']`), so the
limit of indexed properties holds. A key no one can index (an instrumentation or a content key, as
`gen_ai.*`) is not under that limit, and RQL filters and groups by it on the spans.

**Trace values: a `properties` jsonb column on `otel_trace_summaries`, with one GIN index
(`jsonb_path_ops`) for every project.** Ingest writes each span's values to
`otel_spans.properties` (the span's own key, then its ancestors' in the export, then its
resource's, cut to 256 characters, as text), and the summary sweep takes, per key, the first span
value in canonical order, so the root span wins. A standard property that is already a summary
column (user `end_user_id`, session `session_id`, environment `environment`, model `models`,
service `service_name`) is never stored a second time. A filter is `properties @> '{"k":"v"}'`
together with the project and the time range; a group-by reads `properties->>'k'` from the
project's rows in the window.

**The limit is the edition's, and so is what it says.** The entitlements port answers how many
properties of its own a project may index (`maxIndexedPropertiesPerProject`). That number is the
only cap: core adds none, and a missing one reads as 0. In the open-source edition it is a setting
of the deployment, `MAX_INDEXED_PROPERTIES_PER_PROJECT` (`ingest.maxIndexedPropertiesPerProject` in
the config file), 20 by default, 0 to turn indexing off; an organization's `limit_overrides` win
over it. A limit lowered below the current count keeps the indexed properties and refuses new ones.
At the limit, or at 0, the port's optional `limitNotice` gives the text and the link a person sees.
Settings, the forms, Explore and the MCP tools show that one notice, before the try and on the
refusal. Core names no plan, price or setting: without `limitNotice` it says only the count and the
limit. No index or schema depends on the number, so a higher limit costs only the size of the shared
index and of the rows.

**Fill and erase.** A property that becomes indexed (by a person, or a standard one at first
sight) queues `fill_trace_properties`: the backfill reads the raw store (`otlp_raw_exports`, so
only its retention window), then the stored `attributes` of the traces the raw store no longer
holds, and adds the values to spans and summaries that lack them. A trace stored before the amendment
and older than the raw window has no value to fill. Stopping a
property stops capture; its stored values stay until a person erases them, which removes the key
from the project's spans and summaries.

**Measurements (3,000,000 traces in 20 projects, one project with 1,000,000; four properties per
trace; Postgres 16 on a laptop, warm cache, median of 5 runs, `web/scripts/bench-trace-properties.mts`):**

| Read on the 1,000,000-trace project | jsonb + GIN | table + btree |
|---|---|---|
| filter on one organization (27 traces), count and mean, 30 days | 9.3 ms | 3.0 ms |
| filter, newest 50 traces, 30 days | 7.1 ms | 1.8 ms |
| group-by release (count, mean duration), 30 days | 250 ms | 1,486 ms |
| top 50 organizations, 30 days | 433 ms | 211 ms |
| filter on one organization (about 500 traces), 12 months | 11.3 ms | 13.0 ms |
| filter, newest 50 traces, 12 months | 10.5 ms | 4.1 ms |
| group-by release (count, mean duration), 12 months | 1,144 ms | 2,687 ms |
| top 50 organizations, 12 months | 1,752 ms | 532 ms |
| storage for 3,000,000 traces | 33 MB of index (values in the summary row) | 2,014 MB table, 721 MB index |

The table alternative was `trace_properties (project_id, key, value, started_at, trace_id)` with one
btree index on `(project_id, key, value, started_at)`.

Both designs answer a filter on a selective value well under the 500 ms target. A group-by that
reports a metric must join the table back to the summary for each row, which makes the table two
to six times slower there, and it costs about 2.7 GB more for 3,000,000 traces. jsonb wins the
group-by, which the Metric, Flow and Funnel pages need most. A group-by or top values over twelve
months of a 1,000,000-trace project reads every row of the window in both designs (1.1 to 1.8 s with
jsonb): that bound comes from the rows read, not from the design, and the reads run under the
statement timeout of their pool.

**Reads.** The metric form, the query object and RQL read only an indexed property: a
filter is `properties` of a trace filter (any of the values of each name), a group-by is
`{ "property": "<name>" }`, and RQL is `properties['name']` (ADR-0011). A property that is not
indexed is refused with its name and the fix, not answered with no rows. The console lists a
detected one off, with a tooltip that links to it in Settings > General > Trace properties, or,
at the limit, gives the notice and its link. The value picker
offers the 50 most frequent values of each indexed property in the range, in one bounded query.
RQL reads `->>` through the `security_barrier` views, so the GIN index serves the console's other
filters and pages, not RQL.
The Flow, Step flow, Funnel and Map kinds and the page filter of a dashboard and of Explore take
the same filter. The absence of a property (`withoutProperties`, a group-by's "no value")
is `properties ->> 'k' is null`: the index cannot answer it, so it reads the project's rows in the
window, as a group-by does.

**No runtime DDL.** The column and the GIN index exist once for every project (migration `0063`);
a newly indexed key needs no index and no schema change.

## Privacy

Ratel stores the key names of every project's traces; the values of the standard properties,
automatically; and, since the amendment, the scalar values of the keys the sender set on each span
(`otel_spans.attributes`), instrumentation and content-named keys included, by default, on every
project, for as long as the spans are kept. Content keys are stored only as the sender sends them:
the sender's capture switch decides, as for `gen_ai.*` content, and no content key is ever indexed.
A credential key, a location key and the location keys a project names are never stored. Indexing
a property of the user's own adds its trace-level rollup (`properties` and the GIN index) and makes
it work in filters and group-bys. A person stops a property in Settings > General > Trace
properties, or with `change_trace_property` (a column-backed standard property is a core trace
field and cannot be stopped), and erases its rollup values there; the span attributes stay until
the spans are deleted.

A flow, step flow, funnel or map widget groups by one property, a task, a user or a session as
small multiples: one bounded query gives the values of the most traces, then each value's
chart is the same query with the value as one more filter, at most 12 of them, and the traces without
a value are one group. No other query engine reads the properties. The small queries of one project
run at most two at a time in a process, each under the widget's own read timeout.

## Consequences

- One shared GIN index grows with the values of every project; a key with very many distinct
  values (a request id) bloats it. The 200-key bound, the 256-character cut, the opt-in for keys
  of the user's own and the limit per project keep this bounded. The span attributes of those keys are not in the GIN index:
  they grow the span rows only, within the 16 KiB bound.
- Twelve-month group-bys on the largest projects need a pre-aggregate later; the column does not
  prevent one.
- A value set only on a span exported in a later batch than its descendants is still found: the
  sweep reads the whole trace, not one export.
