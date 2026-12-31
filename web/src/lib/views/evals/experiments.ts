import { withFeatureSpan } from "@/lib/contracts/feature-spans";
import type { UsageSubject } from "@/lib/contracts/usage-limits";
import { getLogger } from "@/lib/platform/logger";
import type {
  SandboxRun,
  SandboxVersionSummary,
  StartRunOptions,
  StartRunResult,
} from "@/lib/views/sandboxes";
import { newestByName, onlyByIdRefusal } from "@/lib/views/sandboxes/domain/by-name";
import { EVAL_TRIAL_PREFIX } from "@/lib/views/sandboxes/domain/run";
import type { VersionStatus } from "@/lib/views/sandboxes/domain/version";
import { refusedParam } from "@/lib/views/sandboxes/run-form";
import { resolveDataset } from "./datasets";
import { type CaseVersion, type EvalCase, runInputOf } from "./domain/case";
import { isQueryKind } from "./domain/dataset";
import { currentVersion, datasetOf, type EvalDefinition, runProblem } from "./domain/eval";
import {
  type Experiment,
  type FrozenSuite,
  freezeSuite,
  MAX_EXPERIMENT_TRIALS,
  paramsOfTrial,
  type Trial,
  type TrialOutcome,
  unscored,
} from "./domain/experiment";
import { MAX_PROVIDER_FAILURES, nextTryAt, withFailure } from "./domain/outage";
import { needsExpected } from "./domain/predefined-scorers";
import {
  hasExpectedAnswer,
  type JudgeOutcome,
  NO_EXPECTED_ANSWER,
  scoreTrial,
  type TrialRecord,
} from "./domain/score";
import { isMcpTarget, type McpTarget, SANDBOX_TARGET } from "./domain/target";
import { type JudgeDeps, judgeTrial } from "./judge";
import type { CaseStore } from "./ports/case-store";
import type { DatasetStore } from "./ports/dataset-store";
import type { EvalStore } from "./ports/eval-store";
import type { ExperimentStore } from "./ports/experiment-store";
import type { ScorerLibrary } from "./ports/scorer-library";
import type { TraceSource } from "./ports/trace-source";

/** The public interface of the sandboxes module, as an experiment uses it. */
export type SandboxPort = {
  enabled: (projectId: string) => Promise<boolean>;
  listVersions: (projectId: string, limit: number) => Promise<SandboxVersionSummary[]>;
  getVersion: (projectId: string, versionId: string) => Promise<SandboxVersionSummary | null>;
  startRun: (
    versionId: string,
    input: unknown,
    options: StartRunOptions,
  ) => Promise<StartRunResult>;
  getRun: (projectId: string, runId: string) => Promise<SandboxRun | null>;
  /**
   * The secrets this version declares that neither the sandbox nor the project has. Names only.
   * Absent: not checked at the start, and each trial fails on its own.
   */
  missingSecrets?: (projectId: string, version: SandboxVersionSummary) => Promise<string[]>;
};

/**
 * How the runs of an MCP server start and end. It has the shape of {@link SandboxPort} where an
 * experiment uses it, so the trials, the scorers and the limits are the same.
 */
export type McpServerPort = {
  /** The version of the image that a run of the server takes, or why it cannot run. */
  runtime(
    subject: UsageSubject,
    target: McpTarget,
    asked: string | undefined,
  ): Promise<
    { ok: true; version: SandboxVersionSummary } | Extract<StartExperimentResult, { ok: false }>
  >;
  runs(target: McpTarget): Pick<SandboxPort, "startRun" | "getRun">;
  /** Whether a person of the project chose that Ratel may use the text of its traces in these evals. */
  mayUseTraces(projectId: string): Promise<boolean>;
  /** Whether one of these rows is a copy of a trace. */
  hasTraceRows(projectId: string, versionIds: readonly string[]): Promise<boolean>;
};

export type ExperimentDeps = {
  experiments: ExperimentStore;
  cases: Pick<CaseStore, "list">;
  evals: Pick<EvalStore, "list">;
  datasets: Pick<DatasetStore, "get" | "getByName" | "keepResolved" | "rows" | "addRunRows">;
  library: ScorerLibrary;
  /** The traces that a query dataset resolves when a run starts. */
  traces: TraceSource;
  sandboxes: SandboxPort;
  /** Absent: no eval of an MCP server runs. */
  mcpServers?: McpServerPort;
  judge: JudgeDeps;
  now: () => Date;
};

export type StartExperiment = {
  /**
   * A version id, or `latest`: the newest ready version of the sandbox of the run. That sandbox is
   * `sandbox`, else the sandbox of the evals named, else the sandbox of the newest ready version.
   */
  sandboxVersion: string;
  /** The name of the sandbox of the run (the `name` of its ratel.yaml). */
  sandbox?: string;
  /** The trials of each case. Absent: the trials of its eval. */
  trialsPerCase?: number;
  /** The params of the run. They go over the default params of each eval. */
  params: Record<string, unknown>;
  /** The names of the evals to run. Absent: the suite, each eval of the sandbox. */
  evals?: string[];
  startedBy: string;
  /** May the caller copy captured text into the run? A query dataset needs it. */
  mayCopyContent: boolean;
  /** Only the cases with this label. All of them when it is not there. */
  label?: string;
  name?: string;
};

export type StartExperimentResult =
  | { ok: true; experiment: Experiment }
  | {
      ok: false;
      reason: StartRefusal;
      message: string;
      /**
       * Set on `missing_secrets`, and on `not_ready` when the newest version failed with unset
       * secrets: the sandbox and the names a person sets. Never a value.
       */
      sandbox?: string;
      secrets?: string[];
      /**
       * Set on `not_ready` for a version that the run names or the eval pins, or a newest one
       * still building: its status. A push does not help it, so a tool says no person's step.
       */
      versionStatus?: VersionStatus;
      /**
       * Set on `not_ready` when the ready versions are all of pull requests or other branches: the
       * message says the two ways on, and a plain push is not one of them.
       */
      onlyById?: true;
      /**
       * Set when the eval runs on an MCP server: its id, and what a person does on its page. Null:
       * an agent or a new run lifts the refusal. The steps of a sandbox do not help a server.
       */
      server?: { id: string; personStep: string | null };
    };
export type StartRefusal =
  | "sandboxes_off"
  | "missing_secrets"
  | "not_found"
  | "not_ready"
  | "no_cases"
  | "too_many_running"
  | "too_many_trials"
  | "invalid_params"
  | "wrong_sandbox"
  | "no_content_access"
  | "query_failed"
  | "too_many_rows"
  | "invalid_scorers"
  | "shared_dataset";

/** The open trials of one project at a time. The others wait. */
export const OPEN_TRIALS = 20;
/** A claim that is older than this was left by a process that ended. */
export const CLAIM_STOPPED_MS = 10 * 60_000;
/** The running experiments of one project. */
export const MAX_RUNNING_EXPERIMENTS = 10;
/**
 * The longest time that the VM start budgets of a minute and an hour hold a trial back. Each step
 * of the run tries the start again. After this time the trial is invalid, with the limit name.
 */
export const MAX_START_WAIT_MS = 30 * 60_000;
/**
 * The scorings of one trial. A failed one starts again when its claim ends, so 3 tries take 20
 * minutes: enough for a short failure of the database, and a judge is paid 3 times at most.
 */
export const MAX_SCORING_TRIES = 3;
/** The VM start budgets that free a unit in a short time: a refusal waits, not ends the trial. */
const WAITING_LIMITS: readonly string[] = [
  "sandbox_account_vm_starts_per_minute",
  "sandbox_account_vm_starts_per_hour",
];
const PARALLEL = 5;
const LATEST_OF = 100;

const logger = getLogger("evals/experiments");

/**
 * Freezes the evals, the newest version of each row of their datasets, and their scorers. A query
 * dataset is resolved now, and the run freezes the rows that it found. The suite is each eval of the sandbox
 * of the version (or of no sandbox). Chosen evals run by name. The trials start with
 * `advanceExperiment`.
 */
export async function startExperiment(
  subject: UsageSubject,
  {
    sandboxVersion,
    sandbox,
    trialsPerCase,
    params,
    startedBy,
    mayCopyContent,
    label,
    name,
    evals,
  }: StartExperiment,
  deps: ExperimentDeps,
): Promise<StartExperimentResult> {
  const { projectId, organizationId } = subject;
  if (!(await deps.sandboxes.enabled(projectId))) {
    return refused("sandboxes_off", "Sandboxes are not on for this project.");
  }
  const [allEvals, allCases] = await Promise.all([
    deps.evals.list(projectId),
    deps.cases.list(projectId),
  ]);
  const found = await findVersion(projectId, sandboxVersion, sandbox, allEvals, evals, deps);
  if (!found.ok) return found;
  const { version } = found;
  if (version.status !== "ready") return versionNotReady(version, "named");
  const unset = await missingSecrets(projectId, version, deps);
  if (unset) return unset;
  const runRefusal = refusedParam(version.params, params);
  if (runRefusal) return refused("invalid_params", runRefusal);
  const chosen = chooseEvals(allEvals, evals, version.name);
  if (!chosen.ok) return chosen;
  const shared = sharedDataset(chosen.evals);
  if (shared) return refused("shared_dataset", shared);
  const by = { startedBy, mayCopyContent };
  const resolved = await resolveQueryDatasets(projectId, chosen.evals, by, deps);
  if (!resolved.ok) return resolved;
  const frozen = freezeSuite(chosen.evals, [...allCases, ...resolved.cases], label ?? null, {
    params,
    ...(trialsPerCase === undefined ? {} : { trials: trialsPerCase }),
  });
  const left = leftOut(chosen.evals, evals, frozen);
  if (left) return refused("no_cases", left);
  for (const { name: evalName, params: evalParams } of frozen.evalVersions) {
    const refusal = refusedParam(version.params, evalParams);
    if (refusal) return refused("invalid_params", `${evalName}: ${refusal}`);
  }
  const cases = frozen.caseVersions.length;
  if (cases === 0) {
    return label === undefined
      ? refused("no_cases", "No eval has a case and a gating scorer. Add a case first.")
      : refused("no_cases", `No case has the label ${label}.`);
  }
  const trials = totalTrials(frozen);
  if (trials > MAX_EXPERIMENT_TRIALS) {
    return refused("too_many_trials", `An experiment has at most ${MAX_EXPERIMENT_TRIALS} trials.`);
  }
  const input = {
    ...frozen,
    projectId,
    organizationId,
    evalId: null,
    datasetId: null,
    variants: [],
    changes: {},
    target: SANDBOX_TARGET,
    sandboxVersionId: version.id,
    sandboxName: version.name,
    name: name ?? null,
    labelFilter: label ?? null,
    // A version pushed with no git information has no commit.
    gitCommit: version.git?.commit ?? "",
    gitDirty: version.git?.dirty ?? false,
    params,
    trialsPerCase: trialsPerCase ?? Math.max(...frozen.evalVersions.map((one) => one.trials)),
    startedBy,
  };
  const experiment = await deps.experiments.create(input, MAX_RUNNING_EXPERIMENTS);
  if (!experiment) {
    const message = `The project has ${MAX_RUNNING_EXPERIMENTS} running experiments. Wait for one to end.`;
    return refused("too_many_running", message);
  }
  logger.info(
    {
      project_id: projectId,
      experiment_id: experiment.id,
      evals: frozen.evalVersions.length,
      cases,
      trials,
    },
    "eval experiment started",
  );
  return { ok: true, experiment };
}

/**
 * One step of an experiment: reads which trials ended, starts the next ones, scores the ended ones,
 * and closes the experiment when no trial is open. The starts come first, so the places of the VM
 * are not empty while the judges answer. Two processes may do it at the same time. After the
 * deadline it takes no more trials, and the next step goes on.
 */
export function advanceExperiment(
  experiment: Experiment,
  deps: ExperimentDeps,
  deadline: Date | null = null,
): Promise<{ started: number; finished: number; closed: boolean }> {
  // Left for a process that has the servers: this one would close its trials as invalid.
  if (isMcpTarget(experiment.target) && !deps.mcpServers) {
    return Promise.resolve({ started: 0, finished: 0, closed: false });
  }
  const attributes = {
    "project.id": experiment.projectId,
    "eval.experiment_id": experiment.id,
  };
  return withFeatureSpan(
    "evals",
    "advance_experiment",
    async () => {
      const { experiments } = deps;
      const stopped = new Date(deps.now().getTime() - CLAIM_STOPPED_MS);
      await experiments.releaseStoppedScorings(experiment.id, stopped);
      let finished = await experiments.endStoppedStarts(
        experiment.id,
        stopped,
        unscored("invalid", "The start was interrupted."),
      );
      const late = () => deadline !== null && deps.now() > deadline;
      const vm: VmOfRun = { starts: false, upSince: null };
      const each = <T extends { trial: Trial }>(items: T[], work: (item: T) => Promise<unknown>) =>
        inParallel(items, async (item) => {
          try {
            await work(item);
          } catch (error) {
            // The claim ends after a time, and the next step tries again.
            logger.error(
              { project_id: experiment.projectId, trial_id: item.trial.id, err: error },
              "eval trial not scored",
            );
          }
        });
      const running = await experiments.listRunningTrials(experiment.id, OPEN_TRIALS);
      const ended: EndedTrial[] = [];
      await each(
        running.map((trial) => ({ trial })),
        async ({ trial }) => {
          if (late()) return;
          const read = await readRun(experiment, trial, deps);
          if (goesOn(read, vm)) return;
          if (!gotNoMachine(read)) ended.push({ trial, read });
          // It has no judge, and the starts below must see its outage.
          else if (await finishTrial(experiment, { trial, read }, deps)) finished += 1;
        },
      );
      // A claimed trial is not open, so the project has room for the next one. Only the trials that
      // get their judge right after the starts: a process that stops leaves no more claims.
      await each(ended.slice(0, PARALLEL), async (one) => {
        one.tries = await experiments.claimScoring(one.trial, deps.now());
      });
      let started = 0;
      try {
        const mayStart = !late() && (await deps.sandboxes.enabled(experiment.projectId));
        if (mayStart) started = await startTrials(experiment, vm, deps);
      } finally {
        await each(ended, async (one) => {
          if (one.tries === undefined && late()) return;
          if (await finishTrial(experiment, one, deps)) finished += 1;
        });
      }
      const closed = await experiments.close(experiment.id, deps.now());
      return { started, finished, closed };
    },
    { attributes },
  );
}

/** The experiment's frozen copy of the scorers, not the case, scores a trial. */
export async function scoreRun(
  experiment: Experiment,
  trial: Trial,
  version: CaseVersion,
  run: SandboxRun,
  deps: ExperimentDeps,
): Promise<TrialOutcome> {
  const { result } = run;
  if (run.status === "infra_error" || run.status === "timed_out" || !result) {
    return unscored("invalid", `${run.status}: ${run.reason ?? "The run has no result."}`, {
      traceId: run.traceId,
    });
  }
  const { usage } = result;
  const record: TrialRecord = {
    output: result.output ?? null,
    toolCalls: result.toolCalls,
    durationMs: usage.durationMs,
    costUsd: usage.costUsd ?? null,
    inputTokens: usage.inputTokens ?? null,
    outputTokens: usage.outputTokens ?? null,
  };
  const base = {
    output: record.output,
    toolCalls: result.toolCalls.map(({ name, arguments: args, result: answer, error, source }) => ({
      name,
      arguments: args,
      ...(answer === undefined ? {} : { result: answer }),
      ...(error === undefined ? {} : { error }),
      source,
    })),
    costUsd: record.costUsd,
    durationMs: record.durationMs,
    // A run of an MCP server has no trace.
    traceId: run.traceId ?? (result.traceId || null),
  };
  if (run.status !== "completed") {
    const error = result.error
      ? `${result.error.type}: ${result.error.message}`
      : "The agent failed.";
    return unscored("fail", error, base);
  }
  const scorers = experiment.scorerSnapshots[trial.caseVersionId] ?? [];
  const judged = new Map<string, JudgeOutcome>();
  // At the same time: a trial has a few judges, and each one can wait for its model.
  const judges = scorers.map(async ({ id, definition, ref }) => {
    if (definition.kind !== "judge") return;
    const compares = ref?.source === "predefined" && needsExpected(ref.key);
    if (compares && !hasExpectedAnswer(version.expectedOutput)) {
      const reason = NO_EXPECTED_ANSWER;
      judged.set(id, { status: "not_scored", code: "no_expected_answer", reason });
      return;
    }
    const outcome = await judgeTrial(
      experiment,
      {
        question: definition.config.prompt,
        input: version.input,
        earlierTurns: version.earlierTurns,
        expectedOutput: version.expectedOutput,
        // The answer to a task can quote text of the server. As JSON it is one line, so it cannot
        // look like another part of what the judge reads.
        output:
          experiment.target.kind === "mcp_task" ? JSON.stringify(record.output) : record.output,
        toolCalls: record.toolCalls,
      },
      deps.judge,
    );
    judged.set(id, outcome);
  });
  await Promise.all(judges);
  const score = scoreTrial(record, scorers, judged, version.expectedOutput);
  return { ...base, result: score.result, reason: score.invalidReason, scorers: score.scorers };
}

/**
 * Starts the next trials until there is no place. The first one goes alone: a run steps every few
 * seconds, and most steps find its VM full. Such a step costs one claim and one refused start.
 *
 * In an outage of the VM provider one trial tries it, after a pause, and the others wait for its VM.
 */
async function startTrials(
  experiment: Experiment,
  vm: VmOfRun,
  deps: ExperimentDeps,
): Promise<number> {
  const { experiments } = deps;
  const outage = await experiments.outageOf(experiment.id);
  const vmIsUp = outage && vm.upSince && vm.upSince > outage.failedAt;
  const oneTry = outage !== null && !vmIsUp;
  if (oneTry && (vm.starts || deps.now() < nextTryAt(outage))) return 0;
  const tried = new Set<string>();
  let full = false;
  for (const limit of [1, OPEN_TRIALS]) {
    if (full) break;
    const claimed = await experiments.claimStarts(experiment, OPEN_TRIALS, deps.now(), limit);
    await inParallel(claimed, async (trial) => {
      tried.add(trial.id);
      if (full) return experiments.releaseStart(trial.id);
      const refused = await startTrial(experiment, trial, deps);
      if (refused === "ended" || (refused === "started" && !oneTry)) return;
      full = true;
      // The trials that would start now wait from the same time, so they also end at the same time.
      if (refused === "waiting") {
        await experiments.holdStarts(experiment.id, OPEN_TRIALS, deps.now());
      }
    });
  }
  return tried.size;
}

/**
 * `ended`: the trial is invalid. `full` and `waiting`: the trial went back, and no other trial of the run can start now. A trial
 * that is `waiting` needs a new VM, and a start budget has none.
 */
async function startTrial(
  experiment: Experiment,
  trial: Trial,
  deps: ExperimentDeps,
): Promise<"started" | "ended" | "full" | "waiting"> {
  const { projectId, organizationId } = experiment;
  let sandboxRunId: string | undefined;
  try {
    const version = await deps.experiments.caseVersion(trial.caseVersionId);
    if (!version) throw new Error("the case version is missing");
    // The earlier turns are part of the input, not of the params.
    const started = await runsOf(experiment, deps).startRun(
      experiment.sandboxVersionId,
      runInputOf(version),
      {
        projectId,
        organizationId,
        requestedBy: `${EVAL_TRIAL_PREFIX}${trial.id}`,
        params: paramsOfTrial(experiment, trial),
        fixtures: version.toolFixtures,
        ...(experiment.changes.prompts ? { promptPins: experiment.changes.prompts } : {}),
        // All trials of the version go to one VM: a trial that finds it full starts later.
        whenVmFull: "queue",
      },
    );
    if (started.ok) {
      sandboxRunId = started.run.id;
      await deps.experiments.markRunning(trial.id, sandboxRunId);
      return "started";
    }
    // A place gets free when a run ends.
    if (
      started.reason === "vm_busy" ||
      (started.reason === "limit_reached" &&
        started.limit === "sandbox_concurrent_instances" &&
        started.max > 0)
    ) {
      await deps.experiments.releaseStart(trial.id);
      return "full";
    }
    // A unit of the budget of a minute or an hour gets free soon. The daily limits do not change
    // in the time of a run.
    if (started.reason === "limit_reached" && WAITING_LIMITS.includes(started.limit)) {
      const since = trial.startWaitingSince;
      if (!since || deps.now().getTime() - since.getTime() <= MAX_START_WAIT_MS) {
        await deps.experiments.releaseStart(trial.id, deps.now());
        return "waiting";
      }
    }
    const why =
      started.reason === "limit_reached" ? `${started.limit}: ${started.message}` : started.message;
    await deps.experiments.finish(trial.id, unscored("invalid", `The run was refused. ${why}`));
  } catch (error) {
    logger.error(
      { project_id: projectId, experiment_id: experiment.id, trial_id: trial.id, err: error },
      "eval trial not started",
    );
    const reason = sandboxRunId
      ? "The run started, and its trial was not saved."
      : "The run did not start.";
    await deps.experiments.finish(
      trial.id,
      unscored("invalid", reason, sandboxRunId ? { sandboxRunId } : {}),
    );
  }
  return "ended";
}

/** Where the trials of an experiment run. */
function runsOf(
  { target }: Pick<Experiment, "target">,
  deps: Pick<ExperimentDeps, "sandboxes" | "mcpServers">,
): Pick<SandboxPort, "startRun" | "getRun"> {
  if (!isMcpTarget(target)) return deps.sandboxes;
  if (!deps.mcpServers) throw new Error("evals of MCP servers are not wired");
  return deps.mcpServers.runs(target);
}

/** What a step sees of the VM of the run, in the sandbox runs that go on. */
type VmOfRun = {
  /** A sandbox run waits for its VM. */
  starts: boolean;
  /** The last time that a VM took a sandbox run. The agent can still fail to start in it. */
  upSince: Date | null;
};

type RunRead = { ok: true; run: SandboxRun | null } | { ok: false; error: unknown };

/** A trial whose run does not go on, as the step read it. */
type EndedTrial = {
  trial: Trial;
  read: RunRead;
  /** The result of `claimScoring`. Absent: not claimed yet. */
  tries?: number | null;
};

/** Whether the run waits or runs. Keeps what it shows of the VM. */
function goesOn(read: RunRead, vm: VmOfRun): boolean {
  if (!read.ok || !read.run) return false;
  const { status, startedAt } = read.run;
  if (status === "queued") {
    vm.starts = true;
    return true;
  }
  if (!gotNoMachine(read) && startedAt && (!vm.upSince || startedAt > vm.upSince)) {
    vm.upSince = startedAt;
  }
  return status === "running";
}

function gotNoMachine(read: RunRead): boolean {
  return read.ok && (read.run?.notStarted || read.run?.errorCode === "provider_refused") === true;
}

/** Scores a trial whose run ended. False when it starts again, or another process has it. */
async function finishTrial(
  experiment: Experiment,
  { trial, read, tries: claimed }: EndedTrial,
  deps: ExperimentDeps,
): Promise<boolean> {
  const { projectId } = experiment;
  const tries =
    claimed === undefined ? await deps.experiments.claimScoring(trial, deps.now()) : claimed;
  if (tries === null) return false;
  let outcome: TrialOutcome;
  try {
    if (!read.ok) throw read.error;
    if (tries > MAX_SCORING_TRIES) {
      outcome = unscored("invalid", `The scoring was interrupted ${MAX_SCORING_TRIES} times.`);
    } else if (read.run && gotNoMachine(read)) {
      const ended = await endOfUnstarted(experiment, trial, read.run, deps);
      if (!ended) return false;
      outcome = ended;
    } else {
      const { startedAt } = read.run ?? {};
      if (startedAt) await deps.experiments.providerWorked(experiment.id, startedAt);
      const version = await deps.experiments.caseVersion(trial.caseVersionId);
      outcome =
        read.run && version
          ? await scoreRun(experiment, trial, version, read.run, deps)
          : unscored("invalid", "The sandbox run is not there.");
    }
    await deps.experiments.finish(trial.id, outcome);
  } catch (error) {
    // The claim ends after a time, and a later step tries again.
    if (tries < MAX_SCORING_TRIES) throw error;
    logger.error(
      { project_id: projectId, trial_id: trial.id, err: error },
      "eval trial not scored, and not tried again",
    );
    // Only the kind: the text of an error can quote the trial.
    const kind = error instanceof Error ? error.constructor.name : typeof error;
    outcome = unscored("invalid", `The scoring failed ${tries} times (${kind}).`);
    await deps.experiments.finish(trial.id, outcome);
  }
  logger.info(
    {
      project_id: projectId,
      experiment_id: experiment.id,
      trial_id: trial.id,
      outcome: outcome.result,
    },
    "eval trial finished",
  );
  return true;
}

/** A read that fails counts as a scoring that fails, so it does not keep the trial open for ever. */
async function readRun(
  experiment: Experiment,
  trial: Trial,
  deps: ExperimentDeps,
): Promise<RunRead> {
  if (!trial.sandboxRunId) return { ok: true, run: null };
  try {
    const run = await runsOf(experiment, deps).getRun(experiment.projectId, trial.sandboxRunId);
    return { ok: true, run };
  } catch (error) {
    return { ok: false, error };
  }
}

/**
 * The outcome of a trial whose agent did not start, or null when the trial went back and starts
 * again. In an outage, the trials that did not start end with it: after the last try, or when the
 * provider refuses the account. Each one could else take a try of its own, and a run of thousands of
 * trials would stay open for days.
 */
async function endOfUnstarted(
  experiment: Experiment,
  trial: Trial,
  run: SandboxRun,
  deps: ExperimentDeps,
): Promise<TrialOutcome | null> {
  const { experiments } = deps;
  const read = await experiments.outageOf(experiment.id);
  const why = run.reason ?? "The run has no result.";
  const { traceId } = run;
  let outcome = unscored("invalid", `${run.status}: ${why}`, { traceId });
  if (run.notStarted) {
    const next = withFailure(read, run.finishedAt ?? deps.now());
    if (next) await experiments.setOutage(experiment.id, read, next);
    const failures = next?.failures ?? read?.failures ?? 0;
    if (failures < MAX_PROVIDER_FAILURES) {
      await experiments.startAgain(trial);
      return null;
    }
    outcome = unscored("invalid", `No machine started in ${failures} tries. ${why}`, { traceId });
  }
  const ended = read
    ? await experiments.endPending(experiment.id, { ...outcome, traceId: null })
    : 0;
  logger.warn(
    {
      project_id: experiment.projectId,
      experiment_id: experiment.id,
      trial_id: trial.id,
      ended_trials: ended,
    },
    "eval trial got no machine",
  );
  return outcome;
}

/**
 * The rows of each query dataset of the evals, resolved now and kept, one time for each dataset. A
 * refusal of one dataset refuses the run with its reason.
 */
async function resolveQueryDatasets(
  projectId: string,
  evals: readonly EvalDefinition[],
  { startedBy, mayCopyContent }: Pick<StartExperiment, "startedBy" | "mayCopyContent">,
  deps: ExperimentDeps,
): Promise<{ ok: true; cases: EvalCase[] } | Extract<StartExperimentResult, { ok: false }>> {
  const cases: EvalCase[] = [];
  for (const datasetId of new Set(evals.map(datasetOf))) {
    const dataset = await deps.datasets.get(projectId, datasetId);
    if (!dataset || !isQueryKind(dataset.query)) continue;
    const result = await resolveDataset(projectId, dataset.query, deps.traces, { mayCopyContent });
    if (!result.ok) {
      const reason =
        result.reason === "no_rows" || result.reason === "not_a_query" ? "no_cases" : result.reason;
      return refused(reason, `The dataset "${dataset.name}": ${result.message}`);
    }
    cases.push(...(await deps.datasets.keepResolved(projectId, datasetId, result.rows, startedBy)));
  }
  return { ok: true, cases };
}

/** The evals with these names, or the suite of the sandbox. */
function chooseEvals(
  all: readonly EvalDefinition[],
  names: readonly string[] | undefined,
  sandboxName: string,
): { ok: true; evals: EvalDefinition[] } | Extract<StartExperimentResult, { ok: false }> {
  const ofSandbox = (one: EvalDefinition) => {
    const { target, sandboxName: wanted } = currentVersion(one);
    return !isMcpTarget(target) && (wanted === null || wanted === sandboxName);
  };
  if (names === undefined) return { ok: true, evals: all.filter(ofSandbox) };
  const evals: EvalDefinition[] = [];
  for (const wanted of new Set(names)) {
    const found = all.find((one) => one.name === wanted || one.id === wanted);
    if (!found) return refused("not_found", `There is no eval named "${wanted}".`);
    if (isMcpTarget(currentVersion(found).target)) {
      return refused(
        "wrong_sandbox",
        `The eval "${found.name}" runs an MCP server, not a sandbox. Start a run of that eval.`,
      );
    }
    if (!ofSandbox(found)) {
      const other = currentVersion(found).sandboxName;
      return refused(
        "wrong_sandbox",
        `The eval "${found.name}" runs on the sandbox ${other}, not on ${sandboxName}.`,
      );
    }
    evals.push(found);
  }
  return { ok: true, evals };
}

/**
 * Why the evals of a suite cannot share one run, or null. A trial is of one row version, so two
 * evals that read the same dataset would score the same trials. A run of each eval has no such
 * limit (`eval-runs.ts`).
 */
function sharedDataset(evals: readonly EvalDefinition[]): string | null {
  const seen = new Map<string, string>();
  for (const one of evals) {
    const other = seen.get(datasetOf(one));
    if (other) {
      return `The evals "${other}" and "${one.name}" read the same dataset. Start one run for each eval (POST /api/v1/evals/runs, ratel eval run).`;
    }
    seen.set(datasetOf(one), one.name);
  }
  return null;
}

/** Why a chosen eval is not in the run, or null. The suite leaves such evals out. */
function leftOut(
  evals: readonly EvalDefinition[],
  names: readonly string[] | undefined,
  frozen: FrozenSuite,
): string | null {
  if (names === undefined) return null;
  const kept = new Set(frozen.evalVersions.map(({ evalId }) => evalId));
  const missing = evals.find(({ id }) => !kept.has(id));
  if (!missing) return null;
  const problem = runProblem(currentVersion(missing));
  return problem
    ? `The eval "${missing.name}" cannot run. ${problem}`
    : `The eval "${missing.name}" has no case. Add one first.`;
}

function totalTrials({ caseVersions, evalVersions }: FrozenSuite): number {
  const trials = new Map(evalVersions.map(({ evalId, trials: count }) => [evalId, count]));
  return caseVersions.reduce((sum, { evalId }) => sum + (trials.get(evalId ?? "") ?? 0), 0);
}

/**
 * The version of the run. `latest` is the newest ready version of the sandbox of the run, never of
 * another sandbox: a project can have more than one sandbox.
 */
async function findVersion(
  projectId: string,
  wanted: string,
  sandbox: string | undefined,
  all: readonly EvalDefinition[],
  names: readonly string[] | undefined,
  { sandboxes }: ExperimentDeps,
): Promise<
  { ok: true; version: SandboxVersionSummary } | Extract<StartExperimentResult, { ok: false }>
> {
  if (wanted !== "latest") {
    const version = await sandboxes.getVersion(projectId, wanted);
    if (!version) return refused("not_found", "There is no such sandbox version.");
    if (sandbox !== undefined && version.name !== sandbox) {
      return refused(
        "wrong_sandbox",
        `The version is of the sandbox ${version.name}, not of ${sandbox}.`,
      );
    }
    return { ok: true, version };
  }
  const ofRun = sandbox ?? sandboxOfEvals(all, names);
  if (ofRun !== null && typeof ofRun === "object") return ofRun;
  const versions = await sandboxes.listVersions(projectId, LATEST_OF);
  const version = newestByName(versions, ofRun);
  if (version) return { ok: true, version };
  return notReady(projectId, ofRun, versions, { sandboxes });
}

/** The one sandbox of the evals named, null when they name none, or a refusal for two or more. */
function sandboxOfEvals(
  all: readonly EvalDefinition[],
  names: readonly string[] | undefined,
): string | null | Extract<StartExperimentResult, { ok: false }> {
  if (names === undefined) return null;
  const named = all.filter((one) => names.includes(one.name) || names.includes(one.id));
  const found = new Set(named.flatMap((one) => currentVersion(one).sandboxName ?? []));
  if (found.size <= 1) return [...found][0] ?? null;
  return refused(
    "wrong_sandbox",
    `The evals run on more than one sandbox (${[...found].sort().join(", ")}). Run the evals of one sandbox at a time.`,
  );
}

async function inParallel<T>(items: T[], work: (item: T) => Promise<unknown>): Promise<void> {
  const queue = [...items];
  const lane = async () => {
    for (let item = queue.shift(); item; item = queue.shift()) await work(item);
  };
  await Promise.all(Array.from({ length: PARALLEL }, lane));
}

function refused(reason: StartRefusal, message: string) {
  return { ok: false as const, reason, message };
}

/** The statuses of a version on its way to ready. */
const BUILDING: ReadonlySet<VersionStatus> = new Set(["uploading", "uploaded", "preparing"]);

/**
 * The refusal for one version that is not ready: the one the run names (`named`), the one the eval
 * pins (`pinned`), or the newest while it builds (`newest`). It says what the agent does: wait for a
 * version that builds, else run on another one. A push would make a new version, not this one.
 */
export function versionNotReady(
  version: Pick<SandboxVersionSummary, "id" | "name" | "status">,
  which: "named" | "pinned" | "newest",
): Extract<StartExperimentResult, { ok: false }> {
  const what =
    which === "newest"
      ? `The newest version of the sandbox ${version.name} is ${version.status}`
      : `The sandbox version ${version.id}${which === "pinned" ? ", which the eval pins," : ""} is ${version.status}`;
  const next = BUILDING.has(version.status)
    ? "Wait until it is ready, then start the run again."
    : which === "pinned"
      ? 'Start the run with sandboxVersion "latest", or change the version of the eval with evals_edit.'
      : 'Start the run with sandboxVersion "latest", or with another version that is ready.';
  return {
    ok: false,
    reason: "not_ready",
    message: `${what}. ${next}`,
    versionStatus: version.status,
  };
}

/**
 * The refusal when a run by name finds no version of the sandbox (or of the project, with no
 * sandbox). When all ready versions are of pull requests or other branches, it names them. When the
 * newest version failed and needs secrets that are not set, it names them: a push alone does not
 * help, a person sets them first. Names only, never a value. `versions` is newest first.
 */
export async function notReady(
  projectId: string,
  sandbox: string | null,
  versions: readonly SandboxVersionSummary[],
  deps: Pick<ExperimentDeps, "sandboxes">,
): Promise<Extract<StartExperimentResult, { ok: false }>> {
  // A version of a pull request is not the one to wait for or to repair.
  const newest = versions.find(
    ({ name, onlyById }) => !onlyById && (sandbox === null || name === sandbox),
  );
  const unset = newest?.status === "failed" ? await missingSecrets(projectId, newest, deps) : null;
  if (unset?.secrets && unset.sandbox) {
    return {
      ok: false,
      reason: "not_ready",
      message: `No version of the sandbox ${unset.sandbox} is ready: its newest version failed, and these secrets are not set: ${unset.secrets.join(", ")}. Set them in the Secrets section of the sandbox, then push again.`,
      sandbox: unset.sandbox,
      secrets: unset.secrets,
    };
  }
  if (newest && BUILDING.has(newest.status)) return versionNotReady(newest, "newest");
  const unmerged = onlyByIdRefusal(versions, sandbox);
  if (unmerged) return { ...refused("not_ready", unmerged), onlyById: true };
  return sandbox === null
    ? refused("not_ready", "No sandbox version is ready. Push one first.")
    : refused("not_ready", `No version of the sandbox ${sandbox} is ready. Push one first.`);
}

/**
 * A run whose version needs secrets that are not set refuses at the start, with their names,
 * rather than failing at each trial.
 */
export async function missingSecrets(
  projectId: string,
  version: SandboxVersionSummary,
  deps: Pick<ExperimentDeps, "sandboxes">,
): Promise<Extract<StartExperimentResult, { ok: false }> | null> {
  const names = (await deps.sandboxes.missingSecrets?.(projectId, version)) ?? [];
  if (names.length === 0) return null;
  return {
    ok: false,
    reason: "missing_secrets",
    message: `The sandbox ${version.name} needs these secrets: ${names.join(", ")}. Set them first.`,
    sandbox: version.name,
    secrets: names,
  };
}
