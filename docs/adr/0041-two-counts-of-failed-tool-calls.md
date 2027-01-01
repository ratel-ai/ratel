# 41. Two counts of failed tool calls

## Status

Accepted 2027-01-01 (RTL-2554).

## Context

A tool call can fail while its span has no error status. Often only its result says so, for example
`{"ok": false, "error": "not_found"}`. So two MCP tools, `get_tool_call_stats` and
`list_span_groups`, can give different counts of failed calls for the same tool and window. The RQL
tables differ in the same way. No text said why.

## Decision

1. **Keep both counts.**
   - The span readers count the error status of the span and nothing else: `list_span_groups`, and
     `events.status` and `traces.has_error` in RQL. They show what the trace says.
   - The tool call readers count every failure that ingest finds: `get_tool_call_stats`, and
     `tool_calls.status` in RQL. An SDK call failed when the SDK sent an error event. A span
     failed on its error status or on another sign: `error.type`, an exception, a failed
     `gen_ai.tool.status`, `success = false`, or a captured result that reports an error
     (`web/src/lib/ingest/otlp/derive-tools.ts`).
2. **The text says which count it is.** The description of each of the two MCP tools says what counts
   as a failed call and names the other tool. `describe_rql_schema` says it for the RQL columns.
3. **No rate over failed spans only.** With `errorOnly`, `list_span_groups` gives no `errorRate`. It
   reads only failed spans there, so the rate would always be 1.

## Consequences

- The two counts of a tool can differ, and that is correct. To learn how often a tool fails, use
  `get_tool_call_stats` or the RQL table `tool_calls`.
- The agent and MCP server pages have a third rule: error status or `error.type` (the tools of
  `get_agent`, for example). This decision does not change it.
- A change to how ingest reads a result changes the tool call count and not the span count.
