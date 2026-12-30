import { getDb } from "@/lib/platform/db/client";
import { fmtCost } from "@/lib/platform/format";
import { getLogger } from "@/lib/platform/logger";
import { loadTurnCosts, type TurnCost } from "@/lib/readings/trace-signals/outcomes/turn-cost";
import { recentTurns } from "./cases";
import { MAX_MEASURE_ANSWERS } from "./measure";
import { MAX_AGENT_ANSWERS } from "./plan";
import type { HarnessDb } from "./queries";

/**
 * What the agent answers of a round and of a measurement cost at most (ADR-0039), for a person who
 * starts one and for the monthly limit. It calls no model.
 */

/** The newest turns that give the mean cost of one answer. */
const COST_TURNS = 50;

export type RoundCost = {
  /** What the agent answers of one run cost at most. Null: not known, which is not 0. */
  maxCostUsd: number | null;
  /** The same in words, also when it is not known. */
  cost: string;
  /** What a measurement of both parts costs at most, in words: it asks for more answers than a run. */
  measureCost: string;
};

export type CostDeps = {
  db: HarnessDb;
  costs(projectId: string, turnIds: readonly string[]): Promise<ReadonlyMap<string, TurnCost>>;
};

export function liveCostDeps(db: HarnessDb = getDb()): CostDeps {
  return { db, costs: (projectId, turnIds) => loadTurnCosts(projectId, turnIds, db) };
}

/** The mean cost of one answer of the agent, from its newest traces, or why it is not known. */
export async function answerCost(
  projectId: string,
  { db, costs }: CostDeps,
): Promise<{ usd: number } | { usd: null; why: string }> {
  const turns = await recentTurns(projectId, db, COST_TURNS);
  let read: ReadonlyMap<string, TurnCost>;
  try {
    read = await costs(
      projectId,
      turns.map(({ id }) => id),
    );
  } catch (err) {
    getLogger("harness").warn({ err, project_id: projectId }, "the cost of a run is not known");
    return { usd: null, why: "The cost is not known: the trace costs could not be read." };
  }
  // A turn with a call that has no price would make the mean too low, and a cost of 0 has no price.
  const known = [...read.values()].flatMap(({ costUsd, priced }) =>
    priced && costUsd ? [costUsd] : [],
  );
  if (known.length === 0) {
    return { usd: null, why: "The cost is not known: the newest traces have no cost." };
  }
  return { usd: known.reduce((total, usd) => total + usd, 0) / known.length };
}

export async function loadRoundCost(projectId: string, deps: CostDeps): Promise<RoundCost> {
  const answer = await answerCost(projectId, deps);
  if (answer.usd === null) return notKnown(answer.why);
  const mean = answer.usd;
  const costText = (answers: number, who: string) =>
    `The agent answers cost about ${fmtCost(mean * answers)} at most: ${answers} answers at ${fmtCost(mean)}, the mean of your newest traces. ${who} cost extra.`;
  return {
    maxCostUsd: mean * MAX_AGENT_ANSWERS,
    cost: costText(MAX_AGENT_ANSWERS, "The models that write and judge"),
    measureCost: costText(MAX_MEASURE_ANSWERS, "The models that judge"),
  };
}

function notKnown(why: string): RoundCost {
  return { maxCostUsd: null, cost: why, measureCost: why };
}
