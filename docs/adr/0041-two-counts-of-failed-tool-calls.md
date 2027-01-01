# 41. Two counts of failed tool calls

## Status

Accepted 2027-01-01 (RTL-2554).

## Context

A tool call can fail while its span has no error status: only its result says so, for example
`{"ok": false, "error": "not_found"}`. Ratel has two readers of failed calls, and they give
different counts for the same tool and window. No tool description said why.

## Decision

1. **Keep both counts.**
   - The span readers count the error status of the span and nothing else: `list_span_groups`, and
     `events.status` and `traces.has_error` in RQL. They show what the trace says.
   - The tool call readers count every failure that ingest finds: `get_tool_call_stats`, and
     `tool_calls.status` in RQL. Ingest reads the span or the SDK event, then the result
     (`resultFailureOf` in `web/src/lib/ingest/otlp/derive-tools.ts`).
2. **The text says which count it is.** The description of each of the two MCP tools says what counts
   as a failed call and names the other tool. `describe_rql_schema` says it for the RQL columns.
3. **No rate over failed spans only.** With `errorOnly`, `list_span_groups` gives no `errorRate`. It
   reads only failed spans there, so the rate would always be 1.

## Consequences

- The two counts of a tool can differ, and that is correct. To learn how often a tool fails, use
  `get_tool_call_stats` or the RQL table `tool_calls`.
- A change to how ingest reads a result changes the tool call count and not the span count.
