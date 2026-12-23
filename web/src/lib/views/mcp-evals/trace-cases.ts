import { and, eq, inArray } from "drizzle-orm";
import { traceTurns } from "@/lib/ledger/schema";
import { ch, chRows, raw } from "@/lib/platform/clickhouse/read-sql";
import { telemetryReadClient } from "@/lib/platform/clickhouse/read-store";
import type { getDb } from "@/lib/platform/db/client";
import type { EarlierTurn } from "../evals/domain/case";
import { caseFromTurn, type TurnContent } from "../evals/domain/from-turn";
import type { McpTargetKind } from "../evals/domain/target";

/**
 * Cases that the production traces of a server suggest: the requests of the turns that used it, for
 * the reference agent, or the calls of its tools, for direct calls. They are suggestions: a person
 * reads each one and chooses it, and only then a row exists. It is captured text, so the caller
 * checks the consent of the project first (`trace-consent.ts`).
 */
export type TraceCase = {
  turnId: string;
  /** With no captured text: a name reaches readers that may not read it. */
  name: string;
  input: unknown;
  earlierTurns: EarlierTurn[];
  /** What the agent of the project answered then, as a help to write the expected answer. */
  answer: string | null;
};

export type TraceCasesDeps = {
  /** The newest traces that called the server. */
  serverTraces(projectId: string, serverKey: string, limit: number): Promise<string[]>;
  /** The turn of each trace. */
  turnsOfTraces(projectId: string, traceIds: readonly string[]): Promise<Map<string, string>>;
  loadTurn(projectId: string, turnId: string): Promise<TurnContent | null>;
};

export const MAX_SUGGESTIONS = 25;
const TRACES = 40;
const WINDOW_DAYS = 90;
const PARALLEL = 5;
const ANSWER_CHARS = 2_000;

export async function traceCases(
  projectId: string,
  server: { serverKey: string; tools: readonly string[] },
  kind: McpTargetKind,
  deps: TraceCasesDeps,
): Promise<TraceCase[]> {
  const traces = await deps.serverTraces(projectId, server.serverKey, TRACES);
  const turnOf = await deps.turnsOfTraces(projectId, traces);
  const turnIds = [...new Set(traces.flatMap((trace) => turnOf.get(trace) ?? []))];
  const found: TraceCase[][] = turnIds.map(() => []);
  let next = 0;
  const lane = async () => {
    for (let index = next++; index < turnIds.length; index = next++) {
      const turnId = turnIds[index] ?? "";
      const turn = await deps.loadTurn(projectId, turnId);
      if (!turn) continue;
      found[index] = kind === "mcp_task" ? taskOf(turnId, turn) : callsOf(turnId, turn, server);
    }
  };
  await Promise.all(Array.from({ length: PARALLEL }, lane));
  return withoutRepeats(found.flat()).slice(0, MAX_SUGGESTIONS);
}

/** The newest traces with a span that names the server, on ClickHouse. */
export async function serverTraces(
  projectId: string,
  serverKey: string,
  limit: number,
  now = new Date(),
): Promise<string[]> {
  const since = new Date(now.getTime() - WINDOW_DAYS * 24 * 60 * 60_000);
  const rows = await chRows<{ traceId: string }>(
    await telemetryReadClient(),
    ch`SELECT trace_id AS traceId FROM spans
      WHERE project_id = ${projectId} AND started_at >= ${since} AND mcp_server = ${serverKey}
      GROUP BY trace_id ORDER BY max(started_at) DESC, trace_id LIMIT ${raw(String(limit))}`,
  );
  return rows.map(({ traceId }) => traceId);
}

/** Which of these turns are of the project. */
export async function turnsOfProject(
  projectId: string,
  turnIds: readonly string[],
  db: Pick<ReturnType<typeof getDb>, "select">,
): Promise<Set<string>> {
  if (turnIds.length === 0) return new Set();
  const rows = await db
    .select({ id: traceTurns.id })
    .from(traceTurns)
    .where(and(eq(traceTurns.projectId, projectId), inArray(traceTurns.id, [...turnIds])));
  return new Set(rows.map(({ id }) => id));
}

function taskOf(turnId: string, turn: TurnContent): TraceCase[] {
  const made = caseFromTurn(turn, new Set());
  if (!made) return [];
  const { input, earlierTurns } = made.content;
  // `caseFromTurn` puts a text in `message`: here a person reads and edits the text itself.
  const text = messageOf(input);
  return [
    {
      turnId,
      name: `Turn ${turnId.slice(0, 8)}`,
      input: text ?? input,
      earlierTurns,
      answer: made.sourceOutput?.slice(0, ANSWER_CHARS) ?? null,
    },
  ];
}

function callsOf(
  turnId: string,
  turn: TurnContent,
  { tools }: { tools: readonly string[] },
): TraceCase[] {
  return turn.toolCalls.flatMap(({ name, arguments: args, result, earlier }) => {
    const tool = tools.find((one) => isTool(name, one));
    if (earlier || !tool || !isRecord(args ?? {})) return [];
    return [
      {
        turnId,
        name: `${tool}, turn ${turnId.slice(0, 8)}`,
        input: { tool, arguments: args ?? {} },
        earlierTurns: [],
        answer:
          result === null
            ? null
            : (typeof result === "string" ? result : JSON.stringify(result)).slice(0, ANSWER_CHARS),
      },
    ];
  });
}

/** Clients put the name of the server before the name of a tool: `mcp__orders__get_order`. */
function isTool(recorded: string, tool: string): boolean {
  return recorded === tool || ["__", ".", "/", ":"].some((mark) => recorded.endsWith(mark + tool));
}

function withoutRepeats(cases: readonly TraceCase[]): TraceCase[] {
  const seen = new Set<string>();
  return cases.filter(({ input, earlierTurns }) => {
    const key = JSON.stringify([input, earlierTurns]);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function messageOf(input: unknown): string | null {
  if (!isRecord(input) || Object.keys(input).length !== 1) return null;
  return typeof input.message === "string" ? input.message : null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
