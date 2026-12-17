import { and, desc, eq } from "drizzle-orm";
import { type CompareRefusal, type Comparison, compare } from "@/lib/views/evals/domain/compare";
import { currentVersion } from "@/lib/views/evals/domain/eval";
import type { Experiment, Trial } from "@/lib/views/evals/domain/experiment";
import { runHref, trialHref } from "@/lib/views/evals/paths";
import { type FixTestResult, type SideRuns, type TestRecord, testResult } from "./domain/result";
import { type FixTestRow, fixTests } from "./schema";
import { type FixTestDeps, testKeyOf } from "./start";

/**
 * What the newest test of each fix says (RTL-2304), for the stage (`agents/fix-requests`), the
 * panel and `get_fix`: its result and gates (`domain/result.ts`), with the links to its two runs
 * and to the trials of the cases that changed.
 */

/** A fix test with the links a person follows. */
export type FixTestView = FixTestResult & {
  testId: string | null;
  /** The run pages: the candidate next to the baseline (`?against=`), and each run alone. */
  links: { comparison: string | null; baseline: string | null; candidate: string | null };
  /** The candidate trial of each changed case, by case id. */
  trialLinks: Record<string, string>;
  /**
   * The trials of each compared case on both sides, and the case version they ran (RTL-2306): the
   * panel's example reads the case's input and the two answers from them.
   */
  caseTrials: Record<string, CaseTrials>;
  /** The two eval runs; the fix key names them, so a new test moves it. */
  experimentIds: string[];
};

export type CaseTrials = {
  versionId: string;
  baseline: string | null;
  candidate: string | null;
};

/** The fixes that can be tested now, with their version key, by fix id. */
export type TestableFixes = Map<string, { versionKey: string }>;

/**
 * What the facts read. `experiments` is a function: a project with no test reads no eval, so a
 * caller with no eval core (an older test, a request read) never builds one.
 */
export type FactsDeps = Pick<FixTestDeps, "db" | "configReads"> & {
  experiments: () => Pick<FixTestDeps["experiments"], "evals" | "experiments">;
};

/** The newest test of each fix of the project that has one. */
export async function fixTestFacts(
  projectId: string,
  testable: TestableFixes,
  deps: FactsDeps,
): Promise<Map<string, FixTestView>> {
  const rows = await deps.db
    .selectDistinctOn([fixTests.fixId])
    .from(fixTests)
    .where(eq(fixTests.projectId, projectId))
    .orderBy(fixTests.fixId, desc(fixTests.createdAt));
  const relevant = rows.filter((row) => testable.has(row.fixId));
  if (relevant.length === 0) return new Map();
  const experiments = deps.experiments();
  const definitions = await experiments.evals.list(projectId);
  const read = { experiments, configReads: deps.configReads };
  const views = new Map<string, FixTestView>();
  for (const row of relevant) {
    const definition = definitions.find((one) => one.id === row.evalId);
    const currentKey = testKeyOf({
      fixId: row.fixId,
      versionKey: testable.get(row.fixId)?.versionKey ?? "",
      evalId: row.evalId,
      evalVersionId: definition ? currentVersion(definition).id : null,
    });
    views.set(row.fixId, await viewOf(projectId, row, currentKey, read));
  }
  return views;
}

/** The newest test of one fix, or null. */
export async function latestFixTest(
  projectId: string,
  fixId: string,
  deps: Pick<FixTestDeps, "db">,
): Promise<FixTestRow | null> {
  const [row] = await deps.db
    .select()
    .from(fixTests)
    .where(and(eq(fixTests.projectId, projectId), eq(fixTests.fixId, fixId)))
    .orderBy(desc(fixTests.createdAt))
    .limit(1);
  return row ?? null;
}

type SideDeps = {
  experiments: Pick<FixTestDeps["experiments"], "experiments">;
  configReads: FixTestDeps["configReads"];
};

async function viewOf(
  projectId: string,
  row: FixTestRow,
  currentKey: string,
  deps: SideDeps,
): Promise<FixTestView> {
  const record = recordOf(row);
  const [baseline, candidate] = await Promise.all([
    side(projectId, row.baselineExperimentId, deps),
    side(projectId, row.candidateExperimentId, deps),
  ]);
  let comparison: Comparison | CompareRefusal | null = null;
  if (baseline?.experiment.state === "completed" && candidate?.experiment.state === "completed") {
    comparison = compare(
      { experiment: baseline.experiment, trials: baseline.trials },
      { experiment: candidate.experiment, trials: candidate.trials },
    );
  }
  const result = testResult({
    test: record,
    currentKey,
    baseline: baseline?.runs ?? null,
    candidate: candidate?.runs ?? null,
    comparison,
  });
  // No eval to run is not a refused budget: nothing ran, and a person adds or names an eval.
  const view =
    row.status === "refused" && row.refusalCode === "no_eval"
      ? {
          ...result,
          state: "none" as const,
          method: null,
          nextAction: row.refusalMessage ?? result.nextAction,
        }
      : result;
  const evalId = row.evalId;
  const runLink = (id: string | null) => (evalId && id ? runHref(projectId, evalId, id) : null);
  const trialLinks: Record<string, string> = {};
  const caseTrials: Record<string, CaseTrials> = {};
  if (evalId && candidate && comparison?.ok) {
    for (const one of comparison.cases) {
      const trial = candidate.trials.find((t) => t.caseVersionId === one.candidate?.versionId);
      if (trial)
        trialLinks[one.caseId] = trialHref(projectId, evalId, candidate.experiment.id, trial.id);
      const before = baseline?.trials.find((t) => t.caseVersionId === one.baseline?.versionId);
      const versionId = one.candidate?.versionId ?? one.baseline?.versionId;
      if (versionId)
        caseTrials[one.caseId] = {
          versionId,
          baseline: before?.id ?? null,
          candidate: trial?.id ?? null,
        };
    }
  }
  return {
    ...view,
    testId: row.id,
    links: {
      comparison:
        runLink(row.candidateExperimentId) && row.baselineExperimentId
          ? `${runLink(row.candidateExperimentId)}?against=${row.baselineExperimentId}`
          : null,
      baseline: runLink(row.baselineExperimentId),
      candidate: runLink(row.candidateExperimentId),
    },
    trialLinks,
    caseTrials,
    experimentIds: [row.baselineExperimentId, row.candidateExperimentId].filter(
      (id): id is string => id !== null,
    ),
  };
}

/** One side of a test: its experiment, its trials and the config reads of their runs. */
async function side(
  projectId: string,
  experimentId: string | null,
  deps: SideDeps,
): Promise<{ experiment: Experiment; trials: Trial[]; runs: SideRuns } | null> {
  if (!experimentId) return null;
  const experiment = await deps.experiments.experiments.get(projectId, experimentId);
  if (!experiment) return null;
  const trials = await deps.experiments.experiments.trials(experiment.id);
  const pins = experiment.changes.prompts ?? null;
  const reads = await deps.configReads(
    trials
      .filter((trial) => trial.sandboxRunId !== null)
      .map((trial) => ({ id: trial.sandboxRunId as string, promptPins: pins })),
  );
  return {
    experiment,
    trials,
    runs: {
      state: experiment.state,
      runs: trials.map((trial) => ({
        trialId: trial.id,
        sandboxRunId: trial.sandboxRunId,
        reads: trial.sandboxRunId ? (reads.get(trial.sandboxRunId)?.reads ?? []) : [],
      })),
    },
  };
}

function recordOf(row: FixTestRow): TestRecord {
  return {
    id: row.id,
    testKey: row.testKey,
    status: row.status as TestRecord["status"],
    refusal:
      row.status === "refused"
        ? {
            code: row.refusalCode ?? "refused",
            message: row.refusalMessage ?? "The test was refused.",
          }
        : null,
    promptName: row.promptName,
    evalId: row.evalId,
    evalName: row.evalName,
    trials: row.trials,
    baseline: {
      versionId: row.baselineVersionId,
      label: row.baselineLabel,
      experimentId: row.baselineExperimentId,
    },
    candidate: {
      versionId: row.candidateVersionId,
      label: row.candidateLabel,
      experimentId: row.candidateExperimentId,
    },
  };
}
