import { and, eq, gte, lt, sql } from "drizzle-orm";
import { traceTurns } from "@/lib/ledger/schema";
import { getDb } from "@/lib/platform/db/client";
import {
  GROUP_OF,
  HALLUCINATION_GROUPS,
  type HallucinationGroup,
  kindOf,
} from "@/lib/readings/trace-signals/hallucinations/kinds";
import { traceHallucinations } from "@/lib/readings/trace-signals/schema";
import type { WindowDays } from "@/lib/readings/trace-signals/view";
import { uncheckedReason } from "@/lib/views/health/hallucinations/page-model";
import {
  countWindowTurns,
  loadCoverage,
  loadLastRead,
  type PageDb,
  windowWasRead,
} from "@/lib/views/health/hallucinations/page-queries";
import { hallucinationsHref } from "@/lib/views/health/hallucinations/paths";
import { hasWorkingTool } from "@/lib/views/health/hallucinations/tool-names";

/**
 * The hallucination rate on Agent health's Summary, beside Task completion:
 * the window's turns with at least one finding, of its closed turns, and the
 * way to the Hallucinations page. Null rate when the reading has not run or
 * the window holds no turn.
 */
export interface HallucinationRateCard {
  rate: number | null;
  turnsAffected: number;
  turns: number;
  occurrences: number;
  /** Whether the reading has run for the project. */
  read: boolean;
  /** Whether any group's rules had something to read in the window (`uncheckedReason`); false: nothing could be checked. */
  checked: boolean;
  /** Tools were checked by name only (`tool-names.ts`): a name that never worked is left open. */
  byNameOnly: boolean;
  /** Each group's occurrences, and whether it could be checked. */
  groups: Array<{ group: HallucinationGroup; occurrences: number; checked: boolean }>;
  /** The rate in each day of the window, oldest first; null for a day with no closed turn. Empty before a reading. */
  trend: Array<number | null>;
  /** The rate in the window of the same length just before; null where it had no turn, or where today's rules did not read all of it. */
  previousRate: number | null;
  href: string;
}

/**
 * The window cut into days counted back from its end, oldest first: each day's turns with a
 * finding over its closed turns, or null where it had no closed turn. A day index comes from
 * the queries (`dayIndex`), so a day is 24 hours of the window, not a calendar day.
 */
export function dailyRates(
  days: number,
  turnsByDay: ReadonlyMap<number, number>,
  affectedByDay: ReadonlyMap<number, number>,
): Array<number | null> {
  return Array.from({ length: days }, (_, day) => {
    const turns = turnsByDay.get(day) ?? 0;
    return turns > 0 ? Math.min(1, (affectedByDay.get(day) ?? 0) / turns) : null;
  });
}

/** Which 24 hours of the window a time falls in, from 0 (the oldest). */
const dayIndex = (at: unknown, from: Date) =>
  sql<number>`floor(extract(epoch from (${at} - ${from.toISOString()}::timestamptz)) / 86400)::int`.mapWith(
    Number,
  );

const DAY_MS = 86_400_000;

export async function loadHallucinationRateCard(
  projectId: string,
  windowDays: WindowDays,
  db: PageDb = getDb(),
  now: Date = new Date(),
): Promise<HallucinationRateCard> {
  const window = { from: new Date(now.getTime() - windowDays * DAY_MS), to: now };
  const before = { from: new Date(window.from.getTime() - windowDays * DAY_MS), to: window.from };
  const affectedIn = (range: { from: Date; to: Date }) =>
    and(
      eq(traceHallucinations.projectId, projectId),
      gte(traceHallucinations.occurredAt, range.from),
      lt(traceHallucinations.occurredAt, range.to),
    );
  const [turns, lastRead, coverage, [found], byKind, turnsByDay, affectedByDay, previous] =
    await Promise.all([
      countWindowTurns(projectId, window, db),
      loadLastRead(projectId, db),
      loadCoverage(projectId, window, db),
      db
        .select({
          occurrences: sql<number>`count(*)`.mapWith(Number),
          turnsAffected: sql<number>`count(distinct ${traceHallucinations.turnId})`.mapWith(Number),
        })
        .from(traceHallucinations)
        .where(
          and(
            eq(traceHallucinations.projectId, projectId),
            gte(traceHallucinations.occurredAt, window.from),
            lt(traceHallucinations.occurredAt, window.to),
          ),
        ),
      db
        .select({ kind: traceHallucinations.kind, n: sql<number>`count(*)`.mapWith(Number) })
        .from(traceHallucinations)
        .where(
          and(
            eq(traceHallucinations.projectId, projectId),
            gte(traceHallucinations.occurredAt, window.from),
            lt(traceHallucinations.occurredAt, window.to),
          ),
        )
        .groupBy(traceHallucinations.kind),
      db
        .select({
          day: dayIndex(traceTurns.endedAt, window.from),
          n: sql<number>`count(*)`.mapWith(Number),
        })
        .from(traceTurns)
        .where(
          and(
            eq(traceTurns.projectId, projectId),
            eq(traceTurns.status, "closed"),
            gte(traceTurns.endedAt, window.from),
            lt(traceTurns.endedAt, window.to),
          ),
        )
        .groupBy(sql`1`),
      db
        .select({
          day: dayIndex(traceHallucinations.occurredAt, window.from),
          n: sql<number>`count(distinct ${traceHallucinations.turnId})`.mapWith(Number),
        })
        .from(traceHallucinations)
        .where(affectedIn(window))
        .groupBy(sql`1`),
      Promise.all([
        countWindowTurns(projectId, before, db),
        db
          .select({ n: sql<number>`count(distinct ${traceHallucinations.turnId})`.mapWith(Number) })
          .from(traceHallucinations)
          .where(affectedIn(before)),
        windowWasRead(projectId, before, db),
      ]),
    ]);
  const perGroup = new Map<HallucinationGroup, number>();
  for (const row of byKind) {
    const kind = kindOf(row.kind);
    if (kind) perGroup.set(GROUP_OF[kind], (perGroup.get(GROUP_OF[kind]) ?? 0) + row.n);
  }
  const turnsAffected = found?.turnsAffected ?? 0;
  const read = lastRead.at !== null;
  const byNameOnly =
    (found?.occurrences ?? 0) === 0 &&
    uncheckedReason("tool", coverage) !== null &&
    (await hasWorkingTool(projectId, window, db));
  // A group with a finding was checked, whatever the coverage reads.
  const checked =
    byNameOnly ||
    (found?.occurrences ?? 0) > 0 ||
    HALLUCINATION_GROUPS.some((group) => uncheckedReason(group, coverage) === null);
  const [previousTurns, [previousAffected], previousRead] = previous;
  return {
    rate: read && turns > 0 ? Math.min(1, turnsAffected / turns) : null,
    trend: read
      ? dailyRates(
          windowDays,
          new Map(turnsByDay.map((row) => [row.day, row.n])),
          new Map(affectedByDay.map((row) => [row.day, row.n])),
        )
      : [],
    previousRate:
      previousRead && previousTurns > 0
        ? Math.min(1, (previousAffected?.n ?? 0) / previousTurns)
        : null,
    turnsAffected,
    turns,
    occurrences: found?.occurrences ?? 0,
    read,
    checked,
    byNameOnly,
    groups: HALLUCINATION_GROUPS.map((group) => ({
      group,
      occurrences: perGroup.get(group) ?? 0,
      checked:
        (group === "tool" && byNameOnly) ||
        (perGroup.get(group) ?? 0) > 0 ||
        uncheckedReason(group, coverage) === null,
    })),
    href: hallucinationsHref(projectId, { days: windowDays }),
  };
}
