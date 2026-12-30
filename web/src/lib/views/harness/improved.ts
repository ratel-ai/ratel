import { and, desc, eq, inArray } from "drizzle-orm";
import { candidateTexts, type HarnessDb } from "./queries";
import {
  type HarnessArmResultRow,
  type HarnessCandidateRow,
  type HarnessRunRow,
  harnessArmResults,
  harnessCandidates,
  harnessRuns,
} from "./schema";
import { type ShipState, shipStatesOf } from "./ship";
import type { CandidateKind } from "./types";
import { countedArms } from "./untested";

/** The improved version of each part, and the prompt from before Harness (ADR-0039, decision 12). */

/** The newest ended runs that are read. A part that no newer run improved is history. */
const NEWEST_RUNS = 100;

/** A finished run with what it learned. */
export type LearnedResult = {
  run: HarnessRunRow;
  candidate: HarnessCandidateRow;
  ship: ShipState;
  arms: HarnessArmResultRow[];
};

export type Improved = {
  /** The part that a run improved, with its result. The live version first, else the one that waits. */
  prompt: (LearnedResult & { text: string; original: string }) | null;
  playbook: LearnedResult | null;
};

export async function loadImproved(projectId: string, db: HarnessDb): Promise<Improved> {
  const results = await loadResults(projectId, NEWEST_RUNS, db);
  const prompt = improvedOf("prompt", results);
  const text = prompt && (await candidateTexts([prompt.candidate], db)).get(prompt.candidate.id);
  return {
    prompt: prompt && text ? { ...prompt, text, original: originalOf(prompt, results) } : null,
    playbook: improvedOf("playbook", results),
  };
}

/** The newest ended runs that learned something, the newest first. */
export async function loadResults(
  projectId: string,
  limit: number,
  db: HarnessDb,
): Promise<LearnedResult[]> {
  const runs = await db
    .select()
    .from(harnessRuns)
    .where(
      and(
        eq(harnessRuns.projectId, projectId),
        eq(harnessRuns.kind, "training"),
        eq(harnessRuns.status, "completed"),
      ),
    )
    .orderBy(desc(harnessRuns.createdAt), desc(harnessRuns.id))
    .limit(limit);
  const ids = runs.map(({ id }) => id);
  if (ids.length === 0) return [];
  const [candidates, arms] = await Promise.all([
    db.select().from(harnessCandidates).where(inArray(harnessCandidates.runId, ids)),
    db.select().from(harnessArmResults).where(inArray(harnessArmResults.runId, ids)),
  ]);
  const results = await Promise.all(
    runs.map(async (run): Promise<LearnedResult[]> => {
      const learned = candidates.filter(({ runId }) => runId === run.id);
      if (learned.length === 0) return [];
      const ships = await shipStatesOf(run, learned, db);
      return learned.flatMap((candidate) => {
        const ship = ships.get(candidate.id);
        return ship
          ? [
              {
                run,
                candidate,
                ship,
                arms: countedArms(
                  run,
                  arms.filter(({ runId }) => runId === run.id),
                ),
              },
            ]
          : [];
      });
    }),
  );
  return results.flat();
}

function improvedOf(
  part: CandidateKind,
  newestFirst: readonly LearnedResult[],
): LearnedResult | null {
  const own = newestFirst.filter(({ candidate }) => candidate.kind === part);
  return own.find(({ ship }) => ship.state === "live") ?? own.find(isWaiting) ?? null;
}

/** It passed more cases than the agent as it was, nothing changed since, and it did not go live yet. */
function isWaiting({ run, ship, arms }: LearnedResult): boolean {
  if (ship.changed || ship.history.length > 0 || run.outcomeCode === "unreliable") return false;
  const before = arms.find(({ arm }) => arm === "baseline")?.passRate ?? null;
  const after = arms.find(({ arm }) => arm !== "baseline")?.passRate ?? null;
  return before !== null && after !== null && after > before;
}

/**
 * The prompt that a run started from, and for a prompt that Harness wrote too, the one before that.
 * A prompt that a person published between two runs ends the search.
 */
function originalOf(improved: LearnedResult, results: readonly LearnedResult[]): string {
  let { run } = improved;
  for (;;) {
    const { promptId, baseVersion } = run;
    const earlier =
      promptId !== null &&
      results.find(
        (one) =>
          one.candidate.kind === "prompt" &&
          one.run.promptId === promptId &&
          one.run.createdAt < run.createdAt &&
          one.ship.history.some(({ version }) => version === baseVersion),
      );
    if (!earlier) return run.baseText;
    run = earlier.run;
  }
}
