import { listPrompts } from "@/lib/catalog/agent-config/queries";
import { getDb } from "@/lib/platform/db/client";
import { createDrizzleDatasetStore } from "@/lib/views/evals/adapters/drizzle-dataset-store";
import { type AdviceDeps, liveAdviceDeps, loadRunAdvice } from "./advice";
import { loadHarnessCases } from "./cases";
import {
  type AdviceView,
  adviceView,
  type RunListRow,
  type RunPageModel,
  runListRow,
  runPageModel,
} from "./page-model";
import {
  agentAnswersOf,
  armResultsOf,
  candidatesOf,
  candidateTexts,
  getHarnessRun,
  type HarnessDb,
  listHarnessRuns,
} from "./queries";
import type { HarnessRunRow } from "./schema";
import { shipStatesOf } from "./ship";
import { liveTrackDeps, loadLiveTrack, type TrackDeps } from "./track";

/** The reads of the Harness pages. The callers check the project and the switch first. */

const LIST_LIMIT = 100;
const ASK_CHARS = 160;

export type HarnessListPage = {
  runs: RunListRow[];
  /** Whether a new run of each part is worth its cost, and that cost. */
  advice: AdviceView;
  /** The Catalog prompts that a run can improve. */
  prompts: Array<{ id: string; name: string }>;
};

export async function loadHarnessList(
  projectId: string,
  db: HarnessDb = getDb(),
  costs: AdviceDeps = liveAdviceDeps(db),
): Promise<HarnessListPage> {
  const [runs, prompts, advice] = await Promise.all([
    listHarnessRuns(projectId, LIST_LIMIT, db),
    listPrompts(projectId, { status: "published" }, db),
    loadRunAdvice(projectId, costs),
  ]);
  return {
    runs: runs.map(runListRow),
    advice: adviceView(projectId, advice),
    prompts: prompts.map(({ id, name }) => ({ id, name })),
  };
}

/** One run with its results. Null: the project has no such run. */
export async function loadHarnessRunPage(
  projectId: string,
  runId: string,
  db: HarnessDb = getDb(),
  tracks: TrackDeps = liveTrackDeps(db),
): Promise<RunPageModel | null> {
  const run = await getHarnessRun(projectId, runId, db);
  if (run?.kind !== "training") return null;
  const [candidates, arms, agentAnswers] = await Promise.all([
    candidatesOf(run.id, db),
    armResultsOf(run.id, db),
    agentAnswersOf(run.id, db),
  ]);
  const [texts, asks, ships] = await Promise.all([
    candidateTexts(candidates, db),
    arms.length > 0 ? asksOf(run, db) : new Map<string, string>(),
    shipStatesOf(run, candidates, db),
  ]);
  const shipments = [...ships.values()].flatMap(({ history }) => history);
  const track = await loadLiveTrack(run, shipments, arms, tracks);
  return runPageModel({ run, candidates, texts, arms, agentAnswers, asks, ships, track });
}

/** What the person asked in each test case. A project that keeps no captured text has none. */
async function asksOf(run: HarnessRunRow, db: HarnessDb): Promise<Map<string, string>> {
  if (!run.split || !run.datasetId) return new Map();
  const { test } = await loadHarnessCases(run, { datasets: createDrizzleDatasetStore(db) });
  return new Map(
    test.flatMap(({ id, content }) => {
      const input = content?.input;
      const text = typeof input === "string" ? input : input ? JSON.stringify(input) : "";
      const ask = text.trim().replace(/\s+/g, " ");
      if (!ask) return [];
      return [[id, ask.length > ASK_CHARS ? `${ask.slice(0, ASK_CHARS)}…` : ask] as const];
    }),
  );
}
