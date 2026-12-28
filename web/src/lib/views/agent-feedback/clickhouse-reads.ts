import type { ClickHouseClient } from "@clickhouse/client";
import { FEEDBACK_TOOLS, WRAPPER_TOOLS } from "@/lib/ingest/agent-feedback/calls";
import { ch, chRows, fromChDateTime, raw } from "@/lib/platform/clickhouse/read-sql";
import type { FeedbackRow } from "./model";

/** The most spans one read takes: the newest. A window with more says so (`capped`). */
export const MAX_FEEDBACK_ROWS = 1_000;

export interface FeedbackWindow {
  since: Date;
  until: Date;
}

/** The tool's name: its attribute, else what follows the operation in the span's name. */
const TOOL_NAME = `if(attributes['gen_ai.tool.name'] != '', attributes['gen_ai.tool.name'],
  extract(name, '^(?:execute_tool|(?:MCP send )?tools/call) (.+)$'))`;
const ARGUMENTS = "attributes['gen_ai.tool.call.arguments']";
const named = (tools: readonly string[]) => `'(?:^|__|[./:])(?:${tools.join("|")})$'`;
/**
 * At least what `feedbackCallOf` accepts, which decides: a feedback tool by its name, or a tool that
 * runs another one and has a feedback tool's name in its arguments. A call through such a tool whose
 * arguments are over the bound of a row (16 KB) has none stored, so nothing says that it is feedback.
 */
const MAY_BE_FEEDBACK = raw(`(match(${TOOL_NAME}, ${named(FEEDBACK_TOOLS)})
  OR (match(${TOOL_NAME}, ${named(WRAPPER_TOOLS)}) AND match(${ARGUMENTS}, '${FEEDBACK_TOOLS.join("|")}')))`);

type Row = Omit<FeedbackRow, "startedAt" | "failed"> & { started: string; failed: number };

/**
 * Model calls and searches are left out before their attributes are read, but for a span that has a
 * feedback tool's name: a tracer can put token usage on a tool span, which then has the class of a
 * model call.
 */
const MAY_BE_TOOL = raw(
  `(span_class NOT IN ('llm_call', 'ratel_search') OR match(name, '${FEEDBACK_TOOLS.join("|")}'))`,
);

/** The window's spans that may be feedback calls, newest first. */
export async function readFeedbackRows(
  client: ClickHouseClient,
  projectId: string,
  { since, until }: FeedbackWindow,
): Promise<{ rows: FeedbackRow[]; capped: boolean }> {
  const inWindow = ch`project_id = ${projectId} AND started_at >= ${since} AND started_at < ${until}`;
  // The traces first, with no FINAL: the attributes of the window's other spans are never merged.
  const rows = await chRows<Row>(
    client,
    ch`SELECT trace_id AS traceId, span_id AS spanId, parent_span_id AS parentSpanId,
        session_id AS sessionId, coalesce(agent_key, caller_agent_key) AS agent,
        mcp_server AS mcpServer, ${raw(TOOL_NAME)} AS toolName,
        nullIf(attributes['gen_ai.tool.call.id'], '') AS callId,
        nullIf(${raw(ARGUMENTS)}, '') AS args,
        toUInt8(status_code = 2 OR mapContains(attributes, 'error.type')) AS failed,
        toString(started_at) AS started, duration_ms AS durationMs
      FROM spans FINAL
      WHERE ${inWindow} AND trace_id IN (
          SELECT trace_id FROM spans
          WHERE ${inWindow} AND ${MAY_BE_TOOL} AND ${MAY_BE_FEEDBACK}
        ) AND ${MAY_BE_FEEDBACK}
      ORDER BY started_at DESC, span_id
      LIMIT ${raw(String(MAX_FEEDBACK_ROWS + 1))}`,
  );
  return {
    capped: rows.length > MAX_FEEDBACK_ROWS,
    rows: rows.slice(0, MAX_FEEDBACK_ROWS).map(({ started, failed, ...row }) => ({
      ...row,
      failed: failed === 1,
      startedAt: fromChDateTime(started),
    })),
  };
}
