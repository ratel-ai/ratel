import { and, asc, eq, gt, inArray, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { traceTurnSteps, traceTurns } from "@/lib/ledger/schema";
import { nodeIdOf } from "@/lib/readings/tool-explorer/units";
import { loadTurnContents } from "@/lib/readings/trace-signals/hallucinations/content-queries";
import { loadCallFacts } from "@/lib/readings/trace-signals/hallucinations/run-queries";
import type { FindingEvidence, TurnStep } from "@/lib/views/health/hallucinations/fix-causes";
import type { PageFinding } from "@/lib/views/health/hallucinations/page-model";
import type { PageDb } from "@/lib/views/health/hallucinations/page-queries";

/**
 * What the fixes rest on, read when the page is opened: each finding's turn
 * (its calls, its conversation, the failed call's error) and, where the person
 * corrected the agent, the next turn. The text is the one Traces already
 * shows; nothing here stores or logs it.
 */

/** Findings whose traces are read, newest first. */
export const MAX_FIX_FINDINGS = 500;

/** Kinds the person's next turn explains. */
const NEXT_TURN_KINDS: ReadonlySet<string> = new Set([
  "corrected_by_person",
  "done_but_person_says_not",
  "wrong_reference",
]);
/** Kinds the failed call's error explains. */
const ERROR_KINDS: ReadonlySet<string> = new Set([
  "claimed_done_after_failure",
  "value_not_allowed",
]);

async function nextTurns(turnIds: string[], db: PageDb): Promise<Map<string, string>> {
  if (turnIds.length === 0) return new Map();
  const later = alias(traceTurns, "later");
  const rows = await db
    .select({ turnId: traceTurns.id, nextId: later.id })
    .from(traceTurns)
    .innerJoin(
      later,
      and(
        eq(later.projectId, traceTurns.projectId),
        eq(later.sessionId, traceTurns.sessionId),
        gt(later.startedAt, traceTurns.startedAt),
      ),
    )
    .where(inArray(traceTurns.id, turnIds))
    .orderBy(asc(later.startedAt), asc(later.id));
  const out = new Map<string, string>();
  for (const row of rows) if (!out.has(row.turnId)) out.set(row.turnId, row.nextId);
  return out;
}

export async function loadFixEvidence(
  projectId: string,
  findings: readonly PageFinding[],
  db: PageDb,
): Promise<Map<string, FindingEvidence>> {
  if (findings.length === 0) return new Map();
  const turnIds = [...new Set(findings.map((finding) => finding.turnId))];
  const next = await nextTurns(
    [
      ...new Set(
        findings.filter(({ kind }) => NEXT_TURN_KINDS.has(kind)).map(({ turnId }) => turnId),
      ),
    ],
    db,
  );
  const rows = await db
    .select({
      turnId: traceTurnSteps.turnId,
      ordinal: traceTurnSteps.ordinal,
      kind: sql<"search" | "invoke">`${traceTurnSteps.kind}`,
      targetType: sql<"tool" | "skill" | null>`${traceTurnSteps.targetType}`,
      targetId: traceTurnSteps.targetId,
      outcome: traceTurnSteps.outcome,
      startId: traceTurnSteps.traceEventId,
      endId: traceTurnSteps.endTraceEventId,
    })
    .from(traceTurnSteps)
    .where(
      and(
        eq(traceTurnSteps.projectId, projectId),
        inArray(traceTurnSteps.turnId, [...new Set([...turnIds, ...next.values()])]),
      ),
    )
    .orderBy(asc(traceTurnSteps.turnId), asc(traceTurnSteps.ordinal));
  const steps = new Map<string, TurnStep[]>();
  const eventIds = new Map<string, string[]>();
  const errorEvent = new Map<string, string>();
  for (const row of rows) {
    const tool = nodeIdOf(row);
    steps.set(row.turnId, [
      ...(steps.get(row.turnId) ?? []),
      { ordinal: row.ordinal, tool, ok: row.outcome === "ok" },
    ]);
    eventIds.set(row.turnId, [
      ...(eventIds.get(row.turnId) ?? []),
      row.startId,
      ...(row.endId ? [row.endId] : []),
    ]);
    errorEvent.set(`${row.turnId}:${row.ordinal}`, row.endId ?? row.startId);
  }
  const errorIdOf = (finding: PageFinding): string | undefined =>
    ERROR_KINDS.has(finding.kind)
      ? errorEvent.get(`${finding.turnId}:${finding.stepOrdinal}`)
      : undefined;
  const [contents, facts] = await Promise.all([
    loadTurnContents(projectId, [...eventIds], db),
    loadCallFacts(
      projectId,
      findings.map(errorIdOf).filter((id) => id !== undefined),
    ),
  ]);
  return new Map(
    findings.map((finding) => {
      const nextId = next.get(finding.turnId);
      return [
        finding.id,
        {
          steps: steps.get(finding.turnId) ?? [],
          content: contents.get(finding.turnId) ?? null,
          next: nextId ? (contents.get(nextId) ?? null) : null,
          error: facts.errors.get(errorIdOf(finding) ?? "") ?? null,
        },
      ];
    }),
  );
}
