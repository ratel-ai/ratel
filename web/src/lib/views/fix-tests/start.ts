import { createHash } from "node:crypto";
import { and, eq } from "drizzle-orm";
import type { UsageLimitsPort, UsageSubject } from "@/lib/contracts/usage-limits";
import type { getDb } from "@/lib/platform/db/client";
import { getLogger } from "@/lib/platform/logger";
import {
  combinationCount,
  currentVersion,
  datasetOf,
  type EvalDefinition,
} from "@/lib/views/evals/domain/eval";
import { isMcpTarget } from "@/lib/views/evals/domain/target";
import { startEvalRun } from "@/lib/views/evals/eval-runs";
import type { ExperimentDeps } from "@/lib/views/evals/experiments";
import type { RunConfigReads } from "@/lib/views/sandboxes";
import { testKeyParts } from "./domain/result";
import { type FixTestRow, fixTests } from "./schema";

/**
 * Starts the sandbox test of a prompt-edit fix (RTL-2304) through the eval runs that Ratel already
 * has (`views/evals/eval-runs.ts`, as the pull request checks do): one run of one eval with the
 * base version pinned and one with the candidate pinned, on the same rows and trials. The eval is
 * the one the caller names, else the eval whose newest completed run read the prompt from Ratel.
 *
 * It never publishes and never approves. A refusal (no eval, the daily run budget, the eval run's
 * own refusal) is kept as a `refused` test, so the fix says why instead of skipping in silence.
 * One test per fix and test key: a second start finds the first.
 */

/** A prompt-edit fix as a test reads it. */
export type PromptTestSubject = {
  fixId: string;
  promptName: string;
  /** The fix's version key (`prompt-edits/fixes.ts`): base, candidate, live version. */
  versionKey: string;
  baseline: { versionId: string; label: string };
  candidate: { versionId: string; label: string };
};

export type FixTestDeps = {
  db: Db;
  experiments: ExperimentDeps;
  limits: Pick<UsageLimitsPort, "check">;
  /** The sandbox runs that the project started this UTC day. */
  runsToday(projectId: string): Promise<number>;
  configReads(
    runs: readonly { id: string; promptPins: Record<string, string> | null }[],
  ): Promise<Map<string, RunConfigReads>>;
  /** May a run copy captured text? A query dataset needs it (as for the pull request checks). */
  mayCopyContent(projectId: string): Promise<boolean>;
};

export type StartFixTest = {
  subject: UsageSubject;
  fix: PromptTestSubject;
  /** The eval to run, by name or id. Absent: the eval that covers the prompt. */
  evalName?: string;
  startedBy: string;
  /**
   * A person asked: start again a test of the same key that was refused or that ended, or whose
   * start never finished. A test that runs is returned as it is.
   */
  retry?: boolean;
};

/** A running test with no runs after this time did not finish its start: a retry replaces it. */
const STUCK_START_MS = 10 * 60_000;

export type StartFixTestResult = { row: FixTestRow; created: boolean };

type Db = ReturnType<typeof getDb>;

/** How many of the newest runs of the project are read to find the evals that read a prompt. */
const COVERAGE_WINDOW = 100;

const logger = getLogger("fix-tests/start");

export async function startFixTest(
  input: StartFixTest,
  deps: FixTestDeps,
): Promise<StartFixTestResult> {
  const { subject, fix } = input;
  const { projectId } = subject;
  // A prompt is read by the agent of a sandbox: an eval of an MCP server runs none.
  const definitions = (await deps.experiments.evals.list(projectId)).filter(
    (one) => !isMcpTarget(currentVersion(one).target),
  );
  const chosen = input.evalName
    ? (definitions.find((one) => one.name === input.evalName || one.id === input.evalName) ?? null)
    : await coveringEval(projectId, fix.promptName, definitions, deps);
  const version = chosen ? currentVersion(chosen) : null;
  const testKey = testKeyOf({
    fixId: fix.fixId,
    versionKey: fix.versionKey,
    evalId: chosen?.id ?? null,
    evalVersionId: version?.id ?? null,
  });

  const existing = await findTest(deps.db, projectId, fix.fixId, testKey);
  if (existing && !(input.retry && replaceable(existing, new Date()))) {
    return { row: existing, created: false };
  }
  if (existing) await deps.db.delete(fixTests).where(eq(fixTests.id, existing.id));

  const base = {
    projectId,
    fixId: fix.fixId,
    testKey,
    versionKey: fix.versionKey,
    promptName: fix.promptName,
    evalId: chosen?.id ?? null,
    evalName: chosen?.name ?? null,
    trials: version?.trials ?? 1,
    baselineVersionId: fix.baseline.versionId,
    baselineLabel: fix.baseline.label,
    candidateVersionId: fix.candidate.versionId,
    candidateLabel: fix.candidate.label,
    startedBy: input.startedBy,
  };
  if (!chosen || !version) {
    const message = input.evalName
      ? `There is no eval named "${input.evalName}".`
      : `No sandbox eval is known to use the prompt ${fix.promptName}. Run an eval whose agent reads it with the Ratel SDK, or start the test and name the eval.`;
    return claim(deps.db, {
      ...base,
      status: "refused",
      refusalCode: "no_eval",
      refusalMessage: message,
    });
  }

  // Both sides run every row of the dataset with the eval's trials: refuse before either starts.
  const rows = await deps.experiments.datasets.rows(projectId, datasetOf(chosen));
  const variants = Math.max(1, combinationCount(version.matrix));
  const needed = rows.length * variants * Math.max(1, version.trials) * 2;
  const budget = await deps.limits.check(subject, "sandbox_runs_per_day", {
    current: await deps.runsToday(projectId),
    amount: needed,
  });
  if (!budget.ok) {
    return claim(deps.db, {
      ...base,
      status: "refused",
      refusalCode: "limit_reached",
      refusalMessage: `The test needs ${needed} sandbox runs. ${budget.message}`,
    });
  }

  const claimed = await claim(deps.db, { ...base, status: "running" });
  if (!claimed.created) return claimed;
  const started = await startBoth(input, chosen, deps).catch((err: unknown) => {
    // Never left running with no runs: the fix says why, and a person starts it again.
    logger.error({ err, project_id: projectId, fix_id: fix.fixId }, "fix_test_start_failed");
    return {
      ok: false as const,
      code: "start_failed",
      message: "The test runs did not start. Start the test again.",
      baseline: null,
    };
  });
  const [row] = await deps.db
    .update(fixTests)
    .set(
      started.ok
        ? {
            baselineExperimentId: started.baseline,
            candidateExperimentId: started.candidate,
          }
        : {
            status: "refused",
            refusalCode: started.code,
            refusalMessage: started.message,
            baselineExperimentId: started.baseline,
            finishedAt: new Date(),
          },
    )
    .where(eq(fixTests.id, claimed.row.id))
    .returning();
  logger.info(
    { project_id: projectId, fix_id: fix.fixId, eval_id: chosen.id, ok: started.ok },
    "fix test started",
  );
  return { row: row ?? claimed.row, created: true };
}

/** Whether a person's retry replaces this test: it ended, was refused, or its start never ended. */
function replaceable(row: FixTestRow, now: Date): boolean {
  if (row.status !== "running") return true;
  const stuck = row.baselineExperimentId === null || row.candidateExperimentId === null;
  return stuck && now.getTime() - row.createdAt.getTime() > STUCK_START_MS;
}

/** The test key of a fix's versions and an eval, hashed. */
export function testKeyOf(parts: Parameters<typeof testKeyParts>[0]): string {
  return createHash("sha256").update(testKeyParts(parts)).digest("hex").slice(0, 32);
}

/**
 * The eval that covers a prompt: the one whose newest completed run read the prompt from Ratel
 * (the agent-config reads of its trials). The evals of the newest runs come first.
 */
export async function coveringEval(
  projectId: string,
  promptName: string,
  definitions: readonly EvalDefinition[],
  deps: Pick<FixTestDeps, "experiments" | "configReads">,
): Promise<EvalDefinition | null> {
  const runs = await deps.experiments.experiments.list(projectId, COVERAGE_WINDOW);
  const seen = new Set<string>();
  for (const run of runs) {
    if (!run.evalId || run.state !== "completed" || seen.has(run.evalId)) continue;
    seen.add(run.evalId);
    const definition = definitions.find((one) => one.id === run.evalId);
    if (!definition) continue;
    const trials = await deps.experiments.experiments.trials(run.id);
    const sandboxRuns = trials
      .filter((trial) => trial.sandboxRunId !== null)
      .map((trial) => ({ id: trial.sandboxRunId as string, promptPins: null }));
    const reads = await deps.configReads(sandboxRuns);
    const readsPrompt = [...reads.values()].some((one) =>
      one.reads.some((read) => read.ok && read.prompts.some((p) => p.name === promptName)),
    );
    if (readsPrompt) return definition;
  }
  return null;
}

async function startBoth(
  input: StartFixTest,
  definition: EvalDefinition,
  deps: FixTestDeps,
): Promise<
  | { ok: true; baseline: string; candidate: string }
  | { ok: false; code: string; message: string; baseline: string | null }
> {
  const { subject, fix } = input;
  const mayCopyContent = await deps.mayCopyContent(subject.projectId);
  const side = (name: "baseline" | "candidate", versionId: string) =>
    startEvalRun(
      subject,
      {
        eval: definition.id,
        startedBy: `fix_test:${fix.fixId}`,
        mayCopyContent,
        name: `Fix test ${name}: ${fix.promptName} ${fix[name].label}`,
        changes: { prompts: { [fix.promptName]: versionId } },
      },
      deps.experiments,
    );
  const baseline = await side("baseline", fix.baseline.versionId);
  if (!baseline.ok)
    return { ok: false, code: baseline.reason, message: baseline.message, baseline: null };
  const candidate = await side("candidate", fix.candidate.versionId);
  if (!candidate.ok) {
    return {
      ok: false,
      code: candidate.reason,
      message: candidate.message,
      baseline: baseline.experiment.id,
    };
  }
  return { ok: true, baseline: baseline.experiment.id, candidate: candidate.experiment.id };
}

/** Inserts the test unless one of the same fix and key exists; then it returns that one. */
async function claim(db: Db, values: typeof fixTests.$inferInsert): Promise<StartFixTestResult> {
  const [row] = await db
    .insert(fixTests)
    .values({ ...values, ...(values.status === "refused" ? { finishedAt: new Date() } : {}) })
    .onConflictDoNothing()
    .returning();
  if (row) return { row, created: true };
  const found = await findTest(db, values.projectId, values.fixId, values.testKey);
  if (!found) throw new Error("the fix test is missing after a conflict");
  return { row: found, created: false };
}

async function findTest(
  db: Db,
  projectId: string,
  fixId: string,
  testKey: string,
): Promise<FixTestRow | null> {
  const [row] = await db
    .select()
    .from(fixTests)
    .where(
      and(
        eq(fixTests.projectId, projectId),
        eq(fixTests.fixId, fixId),
        eq(fixTests.testKey, testKey),
      ),
    )
    .limit(1);
  return row ?? null;
}
