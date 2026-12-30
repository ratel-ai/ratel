import { listPrompts } from "@/lib/catalog/agent-config/queries";
import { getDb } from "@/lib/platform/db/client";
import { createDrizzleDatasetStore } from "@/lib/views/evals/adapters/drizzle-dataset-store";
import { type AnswersDeps, liveAnswersDeps, loadArmAnswers } from "./arm-answers";
import { loadHarnessCases, recentTurns } from "./cases";
import { DEFAULT_SCORERS } from "./evaluator";
import { openPart, type PartChoice, partChoices, promptBlocked, waitingRuns } from "./home-model";
import { loadResults } from "./improved";
import {
  type RunListRow,
  type RunPageModel,
  type RunResult,
  runListRow,
  runPageModel,
  runResult,
} from "./page-model";
import {
  type AgentAnswers,
  agentAnswersOf,
  armResultsOf,
  candidatesOf,
  candidateTexts,
  getHarnessRun,
  type HarnessDb,
  listHarnessRuns,
} from "./queries";
import { type CostDeps, liveCostDeps, loadRoundCost, type RoundCost } from "./round-cost";
import type { HarnessArmResultRow, HarnessRunRow } from "./schema";
import { shipStatesOf } from "./ship";
import { liveTrackDeps, loadShownTrack, type TrackDeps } from "./track";
import type { CandidateKind } from "./types";
import { countedArms, isUntested, type OwnAgent } from "./untested";
import { liveOwnAgent } from "./wiring";

/** The reads of the Harness pages. The callers check the project and the switch first. */

const LIST_LIMIT = 100;
/** What the page shows of a question. */
const QUESTION_CHARS = 2_000;

export type HarnessHome = {
  runs: RunListRow[];
  /** The two parts, each with its state and its score. */
  choices: PartChoice[];
  /** The part that the page opens with. */
  part: CandidateKind;
  /** The proven result of each part that waits for a person. */
  waiting: ReadonlyMap<CandidateKind, string>;
  /** Why no run can rewrite the prompt. Null: one can, or no run looked. */
  promptBlocked: string | null;
  hasTraces: boolean;
  /** What a run and a measurement cost at most. */
  cost: RoundCost;
  /** The Catalog prompts that a run can improve. */
  prompts: Array<{ id: string; name: string }>;
};

export async function loadHarnessHome(
  projectId: string,
  db: HarnessDb = getDb(),
  costs: CostDeps = liveCostDeps(db),
): Promise<HarnessHome> {
  const [runs, prompts, cost, results, turns] = await Promise.all([
    listHarnessRuns(projectId, LIST_LIMIT, db),
    listPrompts(projectId, { status: "published" }, db),
    loadRoundCost(projectId, costs),
    loadResults(projectId, LIST_LIMIT, db),
    recentTurns(projectId, db, 1),
  ]);
  const rows = runs.map(runListRow);
  const waiting = waitingRuns(results);
  const blocked = promptBlocked(prompts.length > 0, runs);
  return {
    runs: rows,
    choices: partChoices({ projectId, runs, rows, results, waiting, blocked }),
    part: openPart({ runs, waiting, blocked }),
    waiting,
    promptBlocked: blocked,
    hasTraces: turns.length > 0,
    cost,
    prompts: prompts.map(({ id, name }) => ({ id, name })),
  };
}

/** One run with its results. Null: the project has no such run. */
export async function loadHarnessRunPage(
  projectId: string,
  runId: string,
  db: HarnessDb = getDb(),
  tracks: TrackDeps = liveTrackDeps(db),
  proof: AnswersDeps = liveAnswersDeps(db),
  ownAgent: (run: HarnessRunRow) => Promise<OwnAgent> = liveOwnAgent(db),
): Promise<RunPageModel | null> {
  const run = await getHarnessRun(projectId, runId, db);
  if (run?.kind !== "training") return null;
  const [candidates, arms, agentAnswers, readable] = await Promise.all([
    candidatesOf(run.id, db),
    armResultsOf(run.id, db),
    agentAnswersOf(run.id, db),
    proof.readContent(projectId),
  ]);
  const [texts, result, ships] = await Promise.all([
    candidateTexts(candidates, db),
    loadRunResult(run, { arms, agentAnswers, readable }, db, proof),
    shipStatesOf(run, candidates, db),
  ]);
  const times = [...ships.values()].flatMap(({ history }) => history);
  const [track, own] = await Promise.all([
    loadShownTrack(run, times, countedArms(run, arms), tracks),
    isUntested(run) ? ownAgent(run) : null,
  ]);
  return runPageModel({
    run,
    candidates,
    texts,
    arms,
    agentAnswers,
    result,
    ships,
    track,
    ownAgent: own,
  });
}

/** The before and after, each test case and how the part was trained. */
export async function loadRunResult(
  run: HarnessRunRow,
  {
    arms,
    agentAnswers,
    readable,
  }: { arms: HarnessArmResultRow[]; agentAnswers: AgentAnswers; readable: boolean },
  db: HarnessDb = getDb(),
  answersFrom: Pick<AnswersDeps, "experiments"> = liveAnswersDeps(db),
): Promise<RunResult> {
  // Between two looks of the test both arms have numbers, but they are no result: the test goes on.
  const shown = run.status === "scoring" ? arms.map(stillTested) : countedArms(run, arms);
  const [questions, answers] = await Promise.all([
    readable && shown.length > 0 ? questionsOf(run, db) : new Map<string, string>(),
    loadArmAnswers(run, shown, readable, answersFrom),
  ]);
  // A stand-in run with no eval has one rule, also when an older run did not keep its verdicts.
  const defaultRules =
    run.evaluator === "stand-in" && !run.evalId
      ? (run.rules ?? DEFAULT_SCORERS).map(({ name }) => name)
      : [];
  return runResult({ run, arms: shown, agentAnswers, questions, answers, readable, defaultRules });
}

function stillTested(arm: HarnessArmResultRow): HarnessArmResultRow {
  return arm.status === "completed" ? { ...arm, status: "pending" } : arm;
}

/** What the person asked in each test case. A project that keeps no captured text has none. */
async function questionsOf(run: HarnessRunRow, db: HarnessDb): Promise<Map<string, string>> {
  if (!run.split || !run.datasetId) return new Map();
  const { test } = await loadHarnessCases(run, { datasets: createDrizzleDatasetStore(db) });
  return new Map(
    test.flatMap(({ id, content }) => {
      const question = questionText(content?.input).trim();
      if (!question) return [];
      const cut = `${question.slice(0, QUESTION_CHARS)}…`;
      return [[id, question.length > QUESTION_CHARS ? cut : question] as const];
    }),
  );
}

/** The person's words. A frozen case keeps them as `{ message }`, and another input is JSON. */
function questionText(input: unknown): string {
  if (!input) return "";
  if (typeof input === "string") return input;
  const message = "message" in Object(input) ? (input as { message: unknown }).message : null;
  return typeof message === "string" && Object.keys(input).length === 1
    ? message
    : JSON.stringify(input);
}
