import { sql } from "drizzle-orm";
import { ch, chRows, raw } from "@/lib/platform/clickhouse/read-sql";
import { telemetryReadClient } from "@/lib/platform/clickhouse/read-store";
import type { BoundReadDb } from "@/lib/platform/db/statement-timeout";
import type { ProblemWindow } from "@/lib/readings/session-issues/queries";
import type { SessionTimeline, ToolCall } from "@/lib/readings/trace-problems/types";

/**
 * A session told in order, for an issue's own page: what the user asked (when
 * the agent sends its prompts), what the agent searched for in its own words
 * and what came back, each tool it called and what the call returned. The
 * issue's steps are marked so the failure reads in place. Built from the
 * session's timeline (calls and searches, as the detectors read them) and the
 * few words the same events carry: a search's query and its first hits, a
 * model call's prompt, and the trace a step belongs to.
 */

/** Characters of a search query or a prompt kept: enough to read, never a whole document. */
const MAX_QUERY_CHARS = 300;
const MAX_PROMPT_CHARS = 1_000;
/** Tools named from a search's hits. */
const MAX_HITS = 3;
/** Events of a session read for their words. */
const MAX_TEXT_ROWS = 5_000;

export type StoryStep =
  /** What the user asked, read from a model call's prompt. */
  | { kind: "ask"; id: string; at: number; text: string; traceId: string | null }
  /** A tool search: the agent's own words, and the first tools it found. */
  | {
      kind: "search";
      id: string;
      at: number;
      query: string | null;
      hits: readonly string[];
      issue: boolean;
      traceId: string | null;
    }
  /** A tool call and what it returned. */
  | ({ kind: "call"; id: string; issue: boolean; traceId: string | null } & Pick<
      ToolCall,
      "toolId" | "at" | "outcome" | "tookMs" | "error" | "argsBytes"
    >);

/** What a session's events say: a search's query and first hits, a model call's prompt, the trace a step belongs to. */
export interface TextRow extends Record<string, unknown> {
  id: string;
  type: string;
  at_ms: string | number;
  query: string | null;
  hits: string | null;
  prompt: string | null;
  trace_id: string | null;
}

/**
 * A session's searches, prompts and trace ids, by event id. From ClickHouse when the trace reads
 * use it (RTL-2267), where `at_ms` is a number.
 */
export async function readSessionTexts(
  db: BoundReadDb,
  projectId: string,
  sessionId: string,
  window: ProblemWindow,
): Promise<TextRow[]> {
  const client = await telemetryReadClient();
  if (client) {
    return chRows<TextRow>(
      client,
      ch`SELECT id, type, intDiv(toUnixTimestamp64Micro(event_time) + 500, 1000) AS at_ms,
          if(type IN ('search', 'skill_search'),
            leftUTF8(coalesce(query, JSONExtract(payload, 'query', 'Nullable(String)')),
              ${raw(String(MAX_QUERY_CHARS))}),
            NULL) AS query,
          if(type IN ('search', 'skill_search') AND JSONType(payload, 'hits') = 'Array',
            nullIf(arrayStringConcat(arrayFilter(tool -> tool IS NOT NULL,
              arrayMap(hit -> JSONExtract(hit, 'tool_id', 'Nullable(String)'),
                arraySlice(JSONExtractArrayRaw(payload, 'hits'), 1, ${raw(String(MAX_HITS))}))), ','), ''),
            NULL) AS hits,
          if(type = 'otlp_model_call',
            leftUTF8(JSONExtract(payload, 'prompt', 'Nullable(String)'), ${raw(String(MAX_PROMPT_CHARS))}),
            NULL) AS prompt,
          trace_id
        FROM trace_events FINAL
        WHERE project_id = ${projectId} AND session_id = ${sessionId}
          AND (type IN ('search', 'skill_search', 'otlp_model_call') OR trace_id IS NOT NULL)
          AND event_time >= ${window.from} AND event_time <= ${window.to}
        ORDER BY event_time, id
        LIMIT ${raw(String(MAX_TEXT_ROWS))}`,
    );
  }
  const time = sql`coalesce(occurred_at, received_at)`;
  const result = await db.execute<TextRow>(sql`
    select id::text as id, type,
           (extract(epoch from ${time}) * 1000)::bigint as at_ms,
           case when type in ('search', 'skill_search') then left(coalesce(query, payload->>'query'), ${MAX_QUERY_CHARS}) end as query,
           case when type in ('search', 'skill_search') and jsonb_typeof(payload->'hits') = 'array' then (
             select string_agg(hit->>'tool_id', ',' order by n)
               from jsonb_array_elements(payload->'hits') with ordinality as h(hit, n)
              where n <= ${MAX_HITS}
           ) end as hits,
           case when type = 'otlp_model_call' then left(payload->>'prompt', ${MAX_PROMPT_CHARS}) end as prompt,
           trace_id::text as trace_id
      from trace_events
     where project_id = ${projectId}
       and session_id = ${sessionId}
       and (type in ('search', 'skill_search', 'otlp_model_call') or trace_id is not null)
       and ${time} >= ${window.from.toISOString()}::timestamptz
       and ${time} <= ${window.to.toISOString()}::timestamptz
     order by ${time}, id
     limit ${MAX_TEXT_ROWS}`);
  return result.rows;
}

/** The session's steps in order, the issue's marked, with what its events say. */
export function storySteps(
  timeline: SessionTimeline,
  issueEventIds: ReadonlySet<string>,
  texts: readonly TextRow[],
): StoryStep[] {
  const byId = new Map(texts.map((row) => [row.id, row]));
  const steps: StoryStep[] = timeline.steps.map((step): StoryStep => {
    if (step.kind === "search") {
      const text = byId.get(step.search.eventId);
      return {
        kind: "search",
        id: step.search.eventId,
        at: step.search.at,
        query: text?.query ?? null,
        hits: text?.hits ? text.hits.split(",").filter((hit) => hit.length > 0) : [],
        issue: issueEventIds.has(step.search.eventId),
        traceId: text?.trace_id ?? null,
      };
    }
    const { call } = step;
    return {
      kind: "call",
      id: call.eventId,
      toolId: call.toolId,
      at: call.at,
      outcome: call.outcome,
      tookMs: call.tookMs,
      error: call.error,
      argsBytes: call.argsBytes,
      issue: issueEventIds.has(call.eventId),
      traceId: byId.get(call.eventId)?.trace_id ?? null,
    };
  });
  // A prompt is said once, where it is first sent: every model call of a turn repeats it.
  let lastAsk: string | null = null;
  for (const row of texts) {
    if (row.type !== "otlp_model_call" || !row.prompt || row.prompt === lastAsk) continue;
    lastAsk = row.prompt;
    steps.push({
      kind: "ask",
      id: row.id,
      at: Number(row.at_ms),
      text: row.prompt,
      traceId: row.trace_id,
    });
  }
  // An ask before the step it led to when they share a moment.
  return steps.sort((a, b) => a.at - b.at || (a.kind === "ask" ? -1 : b.kind === "ask" ? 1 : 0));
}

/** The session's story around an issue, against any database a bounded read runs on. */
export async function readSessionStory(
  db: BoundReadDb,
  projectId: string,
  sessionId: string,
  window: ProblemWindow,
  timeline: SessionTimeline,
  issueEventIds: ReadonlySet<string>,
): Promise<StoryStep[]> {
  return storySteps(
    timeline,
    issueEventIds,
    await readSessionTexts(db, projectId, sessionId, window),
  );
}

/** Steps kept either side of each of the issue's steps. */
const AROUND = 3;

export type StoryLine = { step: StoryStep } | { folded: number };

/** The issue's steps with the steps around them, in order; a run of other steps between them folds into a count. */
export function storyLines(steps: readonly StoryStep[]): StoryLine[] {
  const keep = new Set<number>();
  steps.forEach((step, index) => {
    if (step.kind === "ask" || !step.issue) return;
    for (
      let i = Math.max(0, index - AROUND);
      i <= Math.min(steps.length - 1, index + AROUND);
      i += 1
    )
      keep.add(i);
  });
  // The last thing the user asked before the issue is kept too: it says what the agent was doing.
  const first = steps.findIndex((step) => step.kind !== "ask" && step.issue);
  for (let i = first; i >= 0; i -= 1) {
    if (steps[i]!.kind === "ask") {
      keep.add(i);
      break;
    }
  }
  const lines: StoryLine[] = [];
  let folded = 0;
  steps.forEach((step, index) => {
    if (!keep.has(index)) {
      folded += 1;
      return;
    }
    if (folded > 0) lines.push({ folded });
    folded = 0;
    lines.push({ step });
  });
  if (folded > 0) lines.push({ folded });
  return lines;
}
