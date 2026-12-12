import type { TurnSourceMix } from "@/lib/readings/trace-signals/view";

/**
 * How much of its window a reading covers: the runs it read of the runs the
 * window holds now. Agent health, Tasks, `get_agent_health` and `list_tasks`
 * show these same figures. Pure; `views/health/coverage-load.ts` counts.
 *
 * The runs held are the larger of two counts. The ledger's closed turns miss a
 * run that made no turn (a run that calls no tool, sent before `toolRunInsights`
 * was on), and the traces miss one whose spans have expired. SDK runs count in
 * the ledger only: one of them can be many traces.
 */

/**
 * A reading covers a small part of its window when the window holds this many
 * times the runs it read. The sweep reads again at the same point (`sweep.ts`).
 */
export const SMALL_PART_FACTOR = 2;

export interface ReadingCoverage {
  /** When the reading finished. */
  readAt: string | null;
  /** The window both counts are over: the reading's own length, up to now. */
  windowDays: number;
  runsRead: number;
  runsInWindow: number;
  /** The count stopped at its limit: the window holds at least this many. */
  runsInWindowCapped?: true;
  /** At most half of the runs were read: the score must not speak for all of them. */
  low: boolean;
}

export interface CoverageInput {
  readAt: Date | null;
  windowDays: number;
  turnsScanned: number;
  /** Closed turns the window held, when the run left some out (`summary.turnsInWindow`). */
  turnsInWindow?: number | undefined;
  mix: TurnSourceMix;
  /** What the window holds now, each count stopped at `cap`. */
  held: { turns: number; traces: number; cap: number };
}

export function readingCoverage(input: CoverageInput): ReadingCoverage {
  const { held } = input;
  const runsRead = Math.max(input.turnsScanned, input.turnsInWindow ?? 0);
  const inWindow = countsTraces(input.mix) ? Math.max(held.turns, held.traces) : held.turns;
  return {
    readAt: input.readAt?.toISOString() ?? null,
    windowDays: input.windowDays,
    runsRead,
    runsInWindow: Math.max(runsRead, inWindow),
    ...(inWindow >= held.cap ? { runsInWindowCapped: true as const } : {}),
    low: inWindow >= runsRead * SMALL_PART_FACTOR && inWindow > 0,
  };
}

/** Whether a trace is a run here: every run read came from OpenTelemetry. */
export function countsTraces(mix: TurnSourceMix): boolean {
  return mix.declared + mix.inferred === 0;
}

/** "55 of the 30,000 runs in the last 90 days" */
export function coverageRuns(coverage: ReadingCoverage): string {
  const n = (value: number) => value.toLocaleString("en-US");
  const held = `${n(coverage.runsInWindow)}${coverage.runsInWindowCapped ? "+" : ""}`;
  return `${n(coverage.runsRead)} of the ${held} runs in the last ${coverage.windowDays} days`;
}
