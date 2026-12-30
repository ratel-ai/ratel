import type { TurnCost } from "@/lib/readings/trace-signals/outcomes/turn-cost";

/** What a task row stores of its cost: all null when the cost was not read. */
export interface TaskCost {
  costUsd: number | null;
  tokens: number | null;
  priced: boolean | null;
}

export const UNREAD_COST: TaskCost = { costUsd: null, tokens: null, priced: null };

const roundUsd = (usd: number): number => Math.round(usd * 1_000_000) / 1_000_000;

/**
 * A task's cost from its turns' (`loadTurnCosts`); `costs` null: not read. A
 * turn with no entry had no model call with a cost or tokens. `priced` is
 * true only when a call was found and every call had a price; else `costUsd`
 * sums the priced calls, or is null when none had a price.
 */
export function taskCostOf(
  turnIds: readonly string[],
  costs: ReadonlyMap<string, TurnCost> | null,
): TaskCost {
  if (costs === null) return UNREAD_COST;
  const found = turnIds.flatMap((turnId) => {
    const cost = costs.get(turnId);
    return cost ? [cost] : [];
  });
  const priced = found.filter((cost) => cost.costUsd !== null);
  return {
    costUsd:
      priced.length > 0
        ? roundUsd(priced.reduce((sum, cost) => sum + (cost.costUsd ?? 0), 0))
        : null,
    tokens: Math.round(found.reduce((sum, cost) => sum + cost.tokens, 0)),
    priced: found.length > 0 && found.every((cost) => cost.priced && cost.costUsd !== null),
  };
}
