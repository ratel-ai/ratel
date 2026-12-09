import type { SignalTurn } from "@/lib/readings/trace-signals/signals/types";

/**
 * A shadow experiment sends its search as `experiment_*` events (results, comparison), not as a
 * search step, so a turn on such an arm runs a tool with no search step of its own (RP-1801).
 * Such a turn searched: it is not blind. Read by session and time, as the experiment events carry
 * the session of the run but no turn.
 */

/** How long before a turn's first step its experiment search may be: the model's own think time. */
export const EXPERIMENT_SEARCH_LEAD_MS = 60_000;

/** Experiment event times (epoch ms, ascending) by session id. */
export type ExperimentSearches = ReadonlyMap<string, readonly number[]>;

/** Whether an experiment event of the turn's session falls in its span, or just before it. */
export function searchedByExperiment(
  turn: Pick<SignalTurn, "sessionId" | "startedAt" | "endedAt">,
  searches: ExperimentSearches | undefined,
): boolean {
  const times = searches?.get(turn.sessionId);
  if (!times || times.length === 0) return false;
  const from = turn.startedAt.getTime() - EXPERIMENT_SEARCH_LEAD_MS;
  const to = turn.endedAt.getTime();
  return times.some((at) => at >= from && at <= to);
}

/** The turn marked when an experiment arm searched for it; the same turn otherwise. */
export function withExperimentSearch(
  turn: SignalTurn,
  searches: ExperimentSearches | undefined,
): SignalTurn {
  return searchedByExperiment(turn, searches) ? { ...turn, searchedByExperiment: true } : turn;
}
