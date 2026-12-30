import { and, desc, eq, inArray } from "drizzle-orm";
import { getPrompt } from "@/lib/catalog/agent-config/queries";
import { promptVersions } from "@/lib/catalog/agent-config/schema";
import { getDb } from "@/lib/platform/db/client";
import { fmtCost } from "@/lib/platform/format";
import { getLogger } from "@/lib/platform/logger";
import { loadTurnCosts, type TurnCost } from "@/lib/readings/trace-signals/outcomes/turn-cost";
import { failedTurnsSince, recentTurns } from "./cases";
import { MAX_AGENT_ANSWERS } from "./plan";
import { candidatesOf, candidateTexts, type HarnessDb, OPEN_RUN_STATUSES } from "./queries";
import { type HarnessRunRow, harnessRuns } from "./schema";

/**
 * Says if a new run is worth its cost, and what its agent answers cost at most (ADR-0039). A second
 * run on the same prompt and the same failures finds little. It is advice only: it calls no model,
 * it starts nothing, and a person can always start a run.
 */

/** The new failed turns that make a new run worth it. A first guess: no data chose this number. */
export const NEW_FAILED_TURNS = 20;
/** The newest turns that give the mean cost of one answer. */
const COST_TURNS = 50;

export type RunAdvice = {
  state: "no_run" | "worth_it" | "wait";
  /** Why, for a person. */
  reason: string;
  /** What the agent answers of one run cost at most. Null: not known, which is not 0. */
  maxCostUsd: number | null;
  /** The same in words, also when it is not known. */
  cost: string;
};

export type AdviceDeps = {
  db: HarnessDb;
  costs(projectId: string, turnIds: readonly string[]): Promise<ReadonlyMap<string, TurnCost>>;
};

export function liveAdviceDeps(db: HarnessDb = getDb()): AdviceDeps {
  return { db, costs: (projectId, turnIds) => loadTurnCosts(projectId, turnIds, db) };
}

export async function loadRunAdvice(projectId: string, deps: AdviceDeps): Promise<RunAdvice> {
  const [need, cost] = await Promise.all([needOf(projectId, deps.db), costOf(projectId, deps)]);
  return { ...need, ...cost };
}

async function needOf(
  projectId: string,
  db: HarnessDb,
): Promise<Pick<RunAdvice, "state" | "reason">> {
  // A run that was refused or that failed learned nothing, so it does not count as the last run.
  const runs = await db
    .select()
    .from(harnessRuns)
    .where(
      and(
        eq(harnessRuns.projectId, projectId),
        inArray(harnessRuns.status, [...OPEN_RUN_STATUSES, "completed"]),
      ),
    )
    .orderBy(desc(harnessRuns.createdAt), desc(harnessRuns.id));
  const [last] = runs;
  if (!last) return { state: "no_run", reason: "No run has finished yet." };
  if (runs.some(({ status }) => status !== "completed")) {
    return { state: "wait", reason: "A run goes on now. Wait for its end." };
  }
  const changed = await changedPrompt(runs, db);
  if (changed) {
    return { state: "worth_it", reason: `The prompt ${changed} changed since its last run.` };
  }
  const failed = await failedTurnsSince(projectId, last.createdAt, db);
  if (failed >= NEW_FAILED_TURNS) {
    return { state: "worth_it", reason: `${failed} turns failed since the last run.` };
  }
  const turns = failed === 1 ? "1 turn" : `${failed} turns`;
  return {
    state: "wait",
    // With no Catalog prompt, Ratel does not know if the prompt in the code changed.
    reason: `${last.promptId ? "The prompt is the same, and only" : "Only"} ${turns} failed since the last run. Wait for ${NEW_FAILED_TURNS}.`,
  };
}

/**
 * The name of a Catalog prompt with a new text since the last run that improved it. A text that the
 * run itself wrote is not a change: the traces do not show yet what is wrong with it.
 */
async function changedPrompt(
  newestFirst: readonly HarnessRunRow[],
  db: HarnessDb,
): Promise<string | null> {
  const seen = new Set<string>();
  for (const run of newestFirst) {
    if (!run.promptId || seen.has(run.promptId)) continue;
    seen.add(run.promptId);
    const prompt = await getPrompt(run.projectId, run.promptId, db);
    if (!prompt || prompt.status === "archived" || prompt.version === run.baseVersion) continue;
    const [live] = await db
      .select({ text: promptVersions.text })
      .from(promptVersions)
      .where(
        and(eq(promptVersions.promptId, prompt.id), eq(promptVersions.version, prompt.version)),
      );
    const written = await candidateTexts(await candidatesOf(run.id, db), db);
    if (live && ![run.baseText, ...written.values()].includes(live.text)) return prompt.name;
  }
  return null;
}

async function costOf(
  projectId: string,
  { db, costs }: AdviceDeps,
): Promise<Pick<RunAdvice, "maxCostUsd" | "cost">> {
  const turns = await recentTurns(projectId, db, COST_TURNS);
  let read: ReadonlyMap<string, TurnCost>;
  try {
    read = await costs(
      projectId,
      turns.map(({ id }) => id),
    );
  } catch (err) {
    getLogger("harness").warn({ err, project_id: projectId }, "the cost of a run is not known");
    return { maxCostUsd: null, cost: "The cost is not known: the trace costs could not be read." };
  }
  // A turn with a call that has no price would make the mean too low, and a cost of 0 has no price.
  const known = [...read.values()].flatMap(({ costUsd, priced }) =>
    priced && costUsd ? [costUsd] : [],
  );
  if (known.length === 0) {
    return { maxCostUsd: null, cost: "The cost is not known: the newest traces have no cost." };
  }
  const mean = known.reduce((total, usd) => total + usd, 0) / known.length;
  const maxCostUsd = mean * MAX_AGENT_ANSWERS;
  return {
    maxCostUsd,
    cost: `The agent answers cost about ${fmtCost(maxCostUsd)} at most: ${MAX_AGENT_ANSWERS} answers at ${fmtCost(mean)}, the mean of your newest traces. The models that write and judge cost extra.`,
  };
}
