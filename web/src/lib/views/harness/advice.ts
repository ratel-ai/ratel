import { and, desc, eq, inArray } from "drizzle-orm";
import { getPrompt } from "@/lib/catalog/agent-config/queries";
import { promptVersions } from "@/lib/catalog/agent-config/schema";
import { getDb } from "@/lib/platform/db/client";
import { fmtCost } from "@/lib/platform/format";
import { getLogger } from "@/lib/platform/logger";
import { loadTurnCosts, type TurnCost } from "@/lib/readings/trace-signals/outcomes/turn-cost";
import { failedTurnsSince, recentTurns } from "./cases";
import { MAX_MEASURE_ANSWERS } from "./measure";
import { MAX_AGENT_ANSWERS } from "./plan";
import { candidatesOf, candidateTexts, type HarnessDb, OPEN_RUN_STATUSES } from "./queries";
import { partOfRun } from "./run-part";
import { type HarnessRunRow, harnessRuns } from "./schema";
import { liveVersionsOf } from "./ship";
import type { CandidateKind } from "./types";

/**
 * Says for each part if a new run is worth its cost, and what the agent answers of a run cost at most
 * (ADR-0039). A second run of a part on the same agent and the same failures finds little. It is
 * advice only: it calls no model, it starts nothing, and a person can always start a run.
 */

/** The new failed turns that make a new run worth it. A first guess: no data chose this number. */
export const NEW_FAILED_TURNS = 20;
/** The newest turns that give the mean cost of one answer. */
const COST_TURNS = 50;

export type PartAdvice = {
  state: "no_run" | "worth_it" | "wait";
  /** Why, for a person. */
  reason: string;
};

export type RunAdvice = {
  parts: Record<CandidateKind, PartAdvice>;
  /** What the agent answers of one run cost at most. Null: not known, which is not 0. */
  maxCostUsd: number | null;
  /** The same in words, also when it is not known. */
  cost: string;
  /** What a measurement of both parts costs at most, in words: it asks for more answers than a run. */
  measureCost: string;
};

export type AdviceDeps = {
  db: HarnessDb;
  costs(projectId: string, turnIds: readonly string[]): Promise<ReadonlyMap<string, TurnCost>>;
};

export function liveAdviceDeps(db: HarnessDb = getDb()): AdviceDeps {
  return { db, costs: (projectId, turnIds) => loadTurnCosts(projectId, turnIds, db) };
}

export async function loadRunAdvice(projectId: string, deps: AdviceDeps): Promise<RunAdvice> {
  const [parts, cost] = await Promise.all([needsOf(projectId, deps.db), costOf(projectId, deps)]);
  return { parts, ...cost };
}

async function needsOf(projectId: string, db: HarnessDb): Promise<RunAdvice["parts"]> {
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
  const open = runs.some(({ status }) => status !== "completed");
  const needOf = (part: CandidateKind) =>
    needOfPart(
      part,
      runs.filter((run) => partOfRun(run) === part),
      open,
      db,
    );
  const [prompt, playbook] = await Promise.all([needOf("prompt"), needOf("playbook")]);
  return { prompt, playbook };
}

/** `runs`: the runs of this part, the newest first. `open`: a run of any part goes on. */
async function needOfPart(
  part: CandidateKind,
  runs: readonly HarnessRunRow[],
  open: boolean,
  db: HarnessDb,
): Promise<PartAdvice> {
  if (open) return { state: "wait", reason: "A run goes on now. Wait for its end." };
  const [last] = runs;
  if (!last) return { state: "no_run", reason: `No run has improved the ${part} yet.` };
  const own = part === "prompt" ? await changedPrompt(runs, db) : null;
  if (own) return { state: "worth_it", reason: `The prompt ${own} changed since its last run.` };
  // The last run had the other part as it was then, so its scores are about an older agent.
  const live = await liveVersionsOf(last, db);
  const [other, same] =
    part === "prompt"
      ? (["playbook", live.playbook === last.basePlaybookVersion] as const)
      : (["prompt", live.prompt === last.baseVersion] as const);
  if (!same) {
    return {
      state: "worth_it",
      reason: `The live ${other} changed since the last run of the ${part}.`,
    };
  }
  const failed = await failedTurnsSince(last.projectId, last.createdAt, db);
  if (failed >= NEW_FAILED_TURNS) {
    return {
      state: "worth_it",
      reason: `${failed} turns failed since the last run of the ${part}.`,
    };
  }
  const turns = failed === 1 ? "1 turn" : `${failed} turns`;
  return {
    state: "wait",
    // With no Catalog prompt, Ratel does not know if the prompt in the code changed.
    reason: `${last.promptId ? "The prompt is the same, and only" : "Only"} ${turns} failed since the last run of the ${part}. Wait for ${NEW_FAILED_TURNS}.`,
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

/** The mean cost of one answer of the agent, from its newest traces, or why it is not known. */
export async function answerCost(
  projectId: string,
  { db, costs }: AdviceDeps,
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

async function costOf(projectId: string, deps: AdviceDeps): Promise<Omit<RunAdvice, "parts">> {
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

function notKnown(why: string): Omit<RunAdvice, "parts"> {
  return { maxCostUsd: null, cost: why, measureCost: why };
}
