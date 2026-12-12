# `lib/ingest/properties` (L2)

Trace properties ([ADR-0012](../../../../../docs/adr/0012-trace-properties-storage.md)):
which attribute keys a project's traces carry, and the value of the
indexed ones on each span. A property is **detected** when ingest saw its key name, and
**indexed** when Ratel stores its values. Its source is **standard** (the curated list) or
**user** (a key of the project's own).

| Path | Holds |
|---|---|
| `standard.ts` | `STANDARD_PROPERTIES`: the canonical names and the attribute keys that give them, in priority order. `user` (`end_user_id`), `session` (`session_id`), `environment` (`environment`), `model` (`models`) and `service` (`service_name`) are summary columns already and are never stored twice; `organization` (organization, tenant, customer and account ids) and `release` (`service.version`, `app.version`, `release`) go in `properties`. A key of the project's own can give the session too: that is an attribute mapping (`../attribute-mappings`, ADR-0026), not a property. Each spelling under the metadata prefixes of the conventions `SESSION_KEYS` and `USER_KEYS` read counts too. `standardPropertyOf(key)`, `standardProperty(name)` |
| `keys.ts` | pure: `detectPropertyKeys(spans)` (the scalar keys of an export, own keys only, a resource counted once; a name has letters, digits, `_`, `.` and `-` only, and is never `__proto__`, `constructor` or `prototype`; never `gen_ai.*`, `ratel.*`, a key spans store, instrumentation, content, a credential or a location; at most `MAX_KEY_LENGTH` 100), `isCustomAttributeKey(key)` (a property key of the user's own that no standard property maps: what RQL refuses in a filter or a group-by until it is indexed), `isKeptAttributeKey(key)` and `customAttributes(map)` (the keys the sender set that spans store, instrumentation and content-named keys included, never `gen_ai.*`, `ratel.*`, a reserved name, a credential or a location, and their scalar values cut to 256 characters: what `otlp/span-rows.ts` keeps in `otel_spans.attributes`), `isContentNamedKey(key)` (a key that may carry message content: the size bound drops it before the sender's other keys, and no one can index it), `propertyValues(spans, names)` (each span's own value, then its ancestors', then its resource's, cut to `MAX_VALUE_LENGTH` 256, as text), `storedPropertyNames(names)` (the names without a summary column), `namesContentOrLocation(key)` (the last segment names content, an address or a position: `synthesis/traces/attribute-keys.ts` shows no value of such a key) |
| `schema.ts` | `trace_property_keys` (migration `0063`): project, name, state, source, first and last sight, approximate count, `indexed_at` (kept when a property stops, cleared when its values are erased) |
| `store.ts` | `recordPropertyKeys` (one statement under a per-project lock: at most `MAX_DETECTED_KEYS` 200 keys of the user's own; a new standard key starts indexed; a state is never changed), `listTraceProperties(projectId)` (the read the settings section, the MCP tools and the later filter pages use: indexed first, with each standard property's `column`), `findTraceProperty`, `loadIndexedProperties`, `loadStoredPropertyNames(projectId, db)` (one statement: the names `properties` holds, indexed and detected, the most seen first, without the column properties; what RQL, `runQuery` and `describe_rql_schema` read), `countUserIndexed`, `setTracePropertyState`, `clearIndexedAt` |
| `ingest.ts` | `propertyIngest.capture(projectId, spans)`, wired as the `properties` dep of every path that stores spans: the traces route, the queue's worker and the Kafka consumer (`ingest/span-enrichment.ts`), a Kafka replay, and health imports (`ledger/imported-runs.ts`) (`otlp/ingest-spans.ts` passes the values to `otel_spans.properties`; a failure stores the spans without values). At most one key write per export, none for keys this process wrote in the last hour (their sightings are added to the next write); the indexed names are read once a minute per project. A standard property it indexes at first sight queues the fill |
| `fill.ts` | `FILL_TRACE_PROPERTIES_JOB` (`fill_trace_properties`) and `enqueuePropertyFill`: the job `synthesis/traces/register.ts` runs with `synthesis/traces/property-backfill.ts` |
| `actions.ts` | `changeTraceProperty(projectId, { action: "index" \| "stop" \| "erase", name, erase? }, deps)`: an organization admin, outside a support session. A key of the user's own is indexed while `limit.ts` leaves room, else the refusal has the reason `limit`, the notice and its action; a standard property is never counted or refused. Stop keeps the stored values until an erase; a column-backed standard property cannot be stopped. The console's `settings/property-actions.ts` and MCP's `change_trace_property` both call it, with `synthesis/traces/property-storage.ts` |
| `limit.ts` | `indexAllowance(organization, used)`: how many properties of its own a project indexes, the limit (`maxIndexedPropertiesPerProject` of the edition, the only cap; a missing one is 0; in the open-source edition `MAX_INDEXED_PROPERTIES_PER_PROJECT`, 20 by default) and the edition's notice when there is no room for one more. The settings section, the forms, `changeTraceProperty` and the MCP tools all read it. `userIndexedCount(properties)` counts them in a list, as `countUserIndexed` does in SQL. A limit lowered below the count stops nothing: ingest and the reads take every indexed name |
| `test-support.ts` | the export and the route call the integration tests share |

## What is stored, and how to turn it off

The key names of every project's traces (`trace_property_keys`); the values of the standard
properties, automatically; the scalar values of the keys the sender set on each span, instrumentation and
content-named keys included (`otel_spans.attributes`: a select reads them with no index;
content keys only as the sender's capture switch sends them); and the trace-level rollup
of a key of the project's own only after a person indexes it (`otel_spans.properties`,
`otel_trace_summaries.properties`), which filters and group-bys read. Settings > General > Trace
properties (or `change_trace_property`) stops a property, and erases its rollup values from every
span and trace summary of the project; the span attributes stay as long as the spans.
`pnpm backfill:trace-properties --project <id> [--apply]` fills the traces by hand: from the raw
store, then from the stored attributes of the traces the raw store no longer holds. It fills the
values of names that are indexed already: it records no key name.
`pnpm backfill:span-attributes --project <id> [--apply]` gives the spans stored before ingest kept
the project's own keys those keys, from the raw store only (a span older than its
window keeps what it has). It also records the key names of every export the raw store holds, as
ingest does (`propertyIngest.capture`), but only the names the project does not hold: so the keys of
traces sent before a key was recorded appear in Settings, ready to index. Run it before
`backfill:trace-properties`, so that fill reads them too.
