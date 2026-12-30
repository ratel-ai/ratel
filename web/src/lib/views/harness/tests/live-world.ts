import type { NewOtelSpan } from "@/lib/ingest/otlp/schema";
import { traceTurns } from "@/lib/ledger/schema";
import { writeTurnTracesToClickHouse } from "@/lib/ledger/turns/clickhouse-write";
import {
  seedScores,
  seedSpans,
  seedTraceSummaries,
} from "@/lib/platform/clickhouse/seed/test-support";
import type { HarnessDb } from "../queries";

/** Live traffic with scores, topics, tools and models, for the tests of what Harness decides. */

const DAY_MS = 86_400_000;

export type Traffic = {
  /** How many days before now the first and the last task are: `[35, 7]` is the normal period. */
  days: readonly [number, number];
  tasks: number;
  /** The share of the tasks that fail each rule, by the number of the task. */
  fails: (index: number) => boolean;
  topic?: (index: number) => string;
  tool?: (index: number) => string;
  toolFails?: (index: number) => boolean;
  model?: (index: number) => string;
  /** The version of the Catalog prompt "support" that the tasks name. */
  promptVersion?: number;
  /** What the judge read for the scores. */
  judgeReads?: "reply" | "tool_calls";
};

/** Every nth task, so a rate is exact. */
export const every = (n: number) => (index: number) => index % n === 0;

let traces = 0;

/** Closed turns with their traces and a score of each rule. Returns the trace ids. */
export async function seedTraffic(
  { db, projectId, now, rules }: { db: HarnessDb; projectId: string; now: Date; rules: string[] },
  { days, tasks, fails, topic, tool, toolFails, model, promptVersion, judgeReads }: Traffic,
): Promise<string[]> {
  const [first, last] = days;
  const step = ((first - last) * DAY_MS) / (tasks + 1);
  const rows = Array.from({ length: tasks }, (_, index) => {
    traces += 1;
    return {
      index,
      traceId: traces.toString(16).padStart(32, "0"),
      at: new Date(now.getTime() - first * DAY_MS + (index + 1) * step),
      tool: tool?.(index) ?? "lookup_order",
    };
  });
  const turns = await db
    .insert(traceTurns)
    .values(
      rows.map(({ index, traceId, at }) => ({
        projectId,
        sessionId: `s-${traceId}`,
        turnKey: `otlp:${traceId}`,
        turnSource: "otlp",
        lane: "otlp",
        status: "closed",
        startedAt: at,
        endedAt: at,
        lastReceivedAt: at,
        workflowId: topic?.(index) ?? null,
      })),
    )
    .returning({ id: traceTurns.id });
  await seedTraceSummaries(
    rows.map(({ index, traceId, at, tool }) => ({
      projectId,
      traceId,
      startedAt: at,
      durationMs: 500,
      hasError: false,
      inputTokens: 1,
      outputTokens: 1,
      costUsd: "0.01",
      models: [model?.(index) ?? "model-a"],
      tools: [tool],
      spansMaxReceivedAt: at,
      updatedAt: at,
    })),
  );
  await seedSpans(
    rows.map(
      ({ index, traceId, at, tool }) =>
        ({
          projectId,
          traceId,
          spanId: "tool",
          name: tool,
          kind: 1,
          spanClass: "tool",
          startedAt: at,
          endedAt: at,
          durationMs: 1,
          statusCode: toolFails?.(index) ? 2 : 0,
          attributes: promptVersion
            ? { "ratel.prompt.name": "support", "ratel.prompt.version": String(promptVersion) }
            : {},
        }) as NewOtelSpan & { projectId: string },
    ),
  );
  await writeTurnTracesToClickHouse(
    db,
    projectId,
    turns.map(({ id }) => id),
  );
  await seedScores(
    rules.flatMap((scorerId) =>
      rows.map(({ index, traceId, at }) => {
        const passed = !fails(index);
        const value = passed ? 1 : 0;
        return { scorerId, projectId, traceId, traceStartedAt: at, value, passed, judgeReads };
      }),
    ),
  );
  return rows.map(({ traceId }) => traceId);
}
