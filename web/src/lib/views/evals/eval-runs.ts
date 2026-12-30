import { z } from "zod";
import type { UsageSubject } from "@/lib/contracts/usage-limits";
import { getLogger } from "@/lib/platform/logger";
import type { SandboxVersionSummary } from "@/lib/views/sandboxes";
import { newestByName } from "@/lib/views/sandboxes/domain/by-name";
import { refusedParam } from "@/lib/views/sandboxes/run-form";
import { resolveDataset } from "./datasets";
import type { EvalCase } from "./domain/case";
import { isQueryKind } from "./domain/dataset";
import {
  combinationCount,
  combinations,
  currentVersion,
  type EvalDefinition,
  type EvalScorer,
  type EvalVersion,
  evalScorersSchema,
  MAX_COMBINATIONS,
  type ParamMatrix,
  runProblem,
} from "./domain/eval";
import {
  type Experiment,
  freezeEvalRun,
  MAX_EXPERIMENT_TRIALS,
  type RunChanges,
  type Variant,
} from "./domain/experiment";
import { isMcpTarget } from "./domain/target";
import {
  type ExperimentDeps,
  missingSecrets,
  notReady,
  type StartExperimentResult,
  type StartRefusal,
  versionNotReady,
} from "./experiments";
import type { NewRow } from "./ports/dataset-store";
import { matrixNote, namedParams, type RequestDefaults } from "./request-defaults";
import { resolveScorers } from "./scorer-library";

/**
 * A run of one eval (decision `runs-per-eval`). It reads the newest version of the eval, and takes
 * changes for this run only. It freezes the eval version, the rows that it read, a snapshot of each
 * scorer, the runtime version and one variant for each combination of the matrix.
 */
export type StartEvalRun = {
  /** The name or the id of the eval. */
  eval: string;
  startedBy: string;
  /** May the caller copy captured text into the run? A query dataset needs it. */
  mayCopyContent: boolean;
  name?: string;
  changes?: EvalRunChanges;
  /** Set when the request does not show which params a person named (`request-defaults`). */
  requestDefaults?: RequestDefaults;
};

/** `note` says what the run does with a value of the request that is also in the saved matrix. */
export type StartedEvalRun =
  | (Extract<StartExperimentResult, { ok: true }> & { note: string | null })
  | Extract<StartExperimentResult, { ok: false }>;

export type EvalRunChanges = {
  /** Another dataset (its id or its name), for this run only. */
  dataset?: string;
  /** More rows, for this run only. They are not rows of the dataset. */
  rows?: NewRow[];
  /** Other scorers, for this run only. A reference is resolved as for the eval. */
  scorers?: EvalScorer[];
  /** A version id, or `latest`: the newest ready version of the sandbox of the eval. */
  sandboxVersion?: string;
  /** The sandbox of `latest` when the eval names none. */
  sandbox?: string;
  /**
   * They go over the default params of the eval. A param that the run names also replaces its part of
   * the matrix of the eval.
   */
  params?: Record<string, unknown>;
  /** Replaces the matrix of the eval. `{}`: no matrix. */
  matrix?: ParamMatrix;
  trials?: number;
  /** The prompt version id of each prompt name that the trials read, for this run only. */
  prompts?: Record<string, string>;
};

const LATEST_OF = 100;
/**
 * The running runs of one eval each in a project. A start of each eval makes one run for each eval,
 * so this limit is higher than the one of suite runs. The open trials of a project stay limited
 * (`OPEN_TRIALS`), whatever the number of runs.
 */
export const MAX_RUNNING_EVAL_RUNS = 100;
const logger = getLogger("evals/eval-runs");

export async function startEvalRun(
  subject: UsageSubject,
  { eval: wanted, startedBy, mayCopyContent, name, changes = {}, requestDefaults }: StartEvalRun,
  deps: ExperimentDeps,
): Promise<StartedEvalRun> {
  const { projectId, organizationId } = subject;
  if (!(await deps.sandboxes.enabled(projectId))) {
    return refused("sandboxes_off", "Sandboxes are not on for this project.");
  }
  const definition = (await deps.evals.list(projectId)).find(
    (one) => one.name === wanted || one.id === wanted,
  );
  if (!definition) return refused("not_found", `There is no eval named "${wanted}".`);
  const version = currentVersion(definition);
  const runtime = await findRuntime(subject, version, changes, deps);
  if (!runtime.ok) return runtime;
  const unset = isMcpTarget(version.target)
    ? null
    : await missingSecrets(projectId, runtime.version, deps);
  if (unset) return unset;
  // The scorers of one run follow the rules of the scorers of an eval: unique ids, few judges.
  const asked = changes.scorers ? evalScorersSchema.safeParse(changes.scorers) : null;
  if (asked && !asked.success) {
    return refused(
      "invalid_scorers",
      asked.error.issues[0]?.message ?? "The scorers are not valid.",
    );
  }
  const scorers = await resolveScorers(projectId, changes.scorers ?? version.scorers, deps.library);
  if (!scorers.ok) return refused("invalid_scorers", scorers.message);
  const problem = runProblem({ scorers: scorers.scorers });
  if (problem) return refused("invalid_scorers", problem);
  const params = { ...version.params, ...changes.params };
  const askedParams = changes.params ?? {};
  const named = requestDefaults ? namedParams(askedParams, requestDefaults) : askedParams;
  const matrix = changes.matrix ?? savedMatrix(version.matrix, named);
  const note =
    requestDefaults && !changes.matrix ? matrixNote(askedParams, named, version.matrix) : null;
  const matrixName = changes.matrix ? "the matrix" : "the matrix of the eval";
  const variants = variantsOf(runtime.version, params, matrix, matrixName);
  if (!variants.ok) return variants;
  const datasetId =
    changes.dataset === undefined
      ? version.datasetId
      : await findDatasetId(projectId, changes.dataset, deps);
  if (datasetId === null) return refused("not_found", `There is no dataset "${changes.dataset}".`);
  // An eval of an MCP server has a stricter rule for the text of traces than the other evals.
  const traces =
    !isMcpTarget(version.target) || (await deps.mcpServers?.mayUseTraces(projectId)) === true;
  const rows = await datasetRows(
    projectId,
    datasetId,
    { startedBy, mayCopyContent: mayCopyContent && traces },
    deps,
  );
  if (!rows.ok) return rows;
  const added = changes.rows ?? [];
  if (!traces && (await fromTraces(projectId, rows.rows, added, deps))) {
    return refused("no_content_access", NO_TRACE_CONSENT);
  }
  const trials = changes.trials ?? version.trials;
  const rowCount = rows.rows.length + added.length;
  const count = rowCount * Math.max(1, variants.variants.length) * trials;
  if (rowCount === 0) {
    return refused("no_cases", "The dataset of the run has no row. Add a row first.");
  }
  if (count > MAX_EXPERIMENT_TRIALS) {
    const size = { rows: rowCount, variants: variants.variants.length, trials };
    return refused("too_many_trials", tooManyTrials(count, size, matrixName));
  }
  const extra =
    added.length === 0
      ? []
      : await deps.datasets.addRunRows(projectId, datasetId, added, startedBy);
  if (extra === "not_found") return refused("not_found", "There is no such dataset.");
  const frozen = freezeEvalRun(definition, [...rows.rows, ...extra], scorers.scorers, {
    params,
    trials,
  });
  const experiment = await deps.experiments.create(
    {
      ...frozen,
      projectId,
      organizationId,
      evalId: definition.id,
      datasetId,
      variants: variants.variants,
      changes: changesOf(changes, datasetId),
      target: version.target,
      sandboxVersionId: runtime.version.id,
      sandboxName: isMcpTarget(version.target) ? null : runtime.version.name,
      name: name ?? null,
      labelFilter: null,
      gitCommit: runtime.version.git?.commit ?? "",
      gitDirty: runtime.version.git?.dirty ?? false,
      params,
      trialsPerCase: trials,
      startedBy,
    },
    MAX_RUNNING_EVAL_RUNS,
  );
  if (!experiment) {
    const message = `The project has ${MAX_RUNNING_EVAL_RUNS} running runs. Wait for one to end.`;
    return refused("too_many_running", message);
  }
  logEvalRun(experiment, count);
  return { ok: true, experiment, note };
}

export type StartEachEvalRun = {
  /** The names or the ids of the evals. Absent: each eval (of `changes.sandbox`, when given). */
  evals?: string[];
  startedBy: string;
  /** May the caller copy captured text into the runs? A query dataset needs it. */
  mayCopyContent: boolean;
  name?: string;
  changes?: Omit<EvalRunChanges, "rows" | "scorers">;
  /** As in `StartEvalRun`. */
  requestDefaults?: RequestDefaults;
};

/** One part of a start of each eval: its run, or why it did not start. */
export type EachRunPart = { eval: string; evalId: string } & (
  | { ok: true; experiment: Experiment; note: string | null }
  | ({ ok: false } & Omit<Refusal, "ok">)
);

/**
 * One run for each eval, with the same changes. A version of one sandbox does not apply to an eval
 * of another sandbox: that eval takes its own runtime, and its part says so. A refusal of one eval
 * does not stop the others.
 */
export async function startEachEvalRun(
  subject: UsageSubject,
  {
    evals: names,
    startedBy,
    mayCopyContent,
    name,
    changes = {},
    requestDefaults,
  }: StartEachEvalRun,
  deps: ExperimentDeps,
): Promise<{ ok: true; runs: EachRunPart[] } | Refusal> {
  const { projectId } = subject;
  if (!(await deps.sandboxes.enabled(projectId))) {
    return refused("sandboxes_off", "Sandboxes are not on for this project.");
  }
  const all = await deps.evals.list(projectId);
  const chosen = chooseEach(all, names, changes.sandbox);
  if (!chosen.ok) return chosen;
  if (chosen.evals.length === 0) return refused("no_cases", "The project has no eval to run.");
  const asked = changes.sandboxVersion;
  const version =
    asked === undefined || asked === "latest"
      ? null
      : await deps.sandboxes.getVersion(projectId, asked);
  if (asked !== undefined && asked !== "latest" && !version) {
    return refused("not_found", "There is no such sandbox version.");
  }
  const runs: EachRunPart[] = [];
  for (const definition of chosen.evals) {
    const { target, sandboxName: own } = currentVersion(definition);
    const server = isMcpTarget(target);
    const other = version !== null && (server || (own !== null && own !== version.name));
    const result = await startEvalRun(
      subject,
      {
        eval: definition.id,
        startedBy,
        mayCopyContent,
        ...(name ? { name } : {}),
        changes: other ? withoutVersion(changes) : changes,
        ...(requestDefaults ? { requestDefaults } : {}),
      },
      deps,
    );
    const part = { eval: definition.name, evalId: definition.id };
    const otherRuntime = other
      ? `The version ${version.id} is of the sandbox ${version.name}. This eval runs on ${server ? "an MCP server" : own}, so it took its own runtime.`
      : null;
    runs.push(
      result.ok
        ? {
            ...part,
            ok: true,
            experiment: result.experiment,
            note: [otherRuntime, result.note].filter(Boolean).join(" ") || null,
          }
        : { ...part, ...result },
    );
  }
  return { ok: true, runs };
}

function chooseEach(
  all: readonly EvalDefinition[],
  names: readonly string[] | undefined,
  sandbox: string | undefined,
): { ok: true; evals: EvalDefinition[] } | Refusal {
  if (names === undefined) {
    const ofSandbox = (one: EvalDefinition) => {
      const { target, sandboxName: own } = currentVersion(one);
      if (sandbox === undefined) return true;
      return !isMcpTarget(target) && (own === null || own === sandbox);
    };
    return { ok: true, evals: all.filter(ofSandbox) };
  }
  const evals: EvalDefinition[] = [];
  for (const wanted of new Set(names)) {
    const found = all.find((one) => one.name === wanted || one.id === wanted);
    if (!found) return refused("not_found", `There is no eval named "${wanted}".`);
    evals.push(found);
  }
  return { ok: true, evals };
}

function withoutVersion(changes: StartEachEvalRun["changes"] & object) {
  const { sandboxVersion: _, ...rest } = changes;
  return rest;
}

/**
 * The runtime of the run: the version that the run names, else the version that the eval pins,
 * else the newest ready version of the sandbox of the eval.
 */
async function findRuntime(
  subject: UsageSubject,
  version: EvalVersion,
  { sandboxVersion: asked, sandbox }: Pick<EvalRunChanges, "sandboxVersion" | "sandbox">,
  { sandboxes, mcpServers }: ExperimentDeps,
): Promise<{ ok: true; version: SandboxVersionSummary } | Refusal> {
  const { projectId } = subject;
  if (isMcpTarget(version.target)) {
    return (
      (await mcpServers?.runtime(subject, version.target, asked)) ?? {
        ...refused("not_ready", "Evals of MCP servers are not available here."),
        server: { id: version.target.serverId, personStep: null },
      }
    );
  }
  const wanted = asked ?? version.sandboxVersionId ?? "latest";
  const sandboxName = version.sandboxName ?? sandbox ?? null;
  if (wanted === "latest") {
    const versions = await sandboxes.listVersions(projectId, LATEST_OF);
    const found = newestByName(versions, sandboxName);
    if (found) return { ok: true, version: found };
    return notReady(projectId, sandboxName, versions, { sandboxes });
  }
  const found = await sandboxes.getVersion(projectId, wanted);
  if (!found) return refused("not_found", "There is no such sandbox version.");
  if (sandboxName !== null && found.name !== sandboxName) {
    return refused(
      "wrong_sandbox",
      `The version is of the sandbox ${found.name}, and the eval runs on ${sandboxName}.`,
    );
  }
  if (found.status !== "ready") return versionNotReady(found, asked ? "named" : "pinned");
  return { ok: true, version: found };
}

/** The matrix of the eval, without the params that the run names. The others stay. */
function savedMatrix(matrix: ParamMatrix, named: Record<string, unknown>): ParamMatrix {
  return Object.fromEntries(Object.entries(matrix).filter(([name]) => !Object.hasOwn(named, name)));
}

/** One variant for each combination, each checked against the declared params of the runtime. */
function variantsOf(
  runtime: SandboxVersionSummary,
  params: Record<string, unknown>,
  matrix: ParamMatrix,
  matrixName: string,
): { ok: true; variants: Variant[] } | Refusal {
  const base = refusedParam(runtime.params, params);
  if (base) return refused("invalid_params", base);
  if (combinationCount(matrix) > MAX_COMBINATIONS) {
    return refused(
      "invalid_params",
      `The matrix has ${combinationCount(matrix)} combinations. A run has at most ${MAX_COMBINATIONS}.`,
    );
  }
  const variants = combinations(matrix).map((combination, index) => ({
    index,
    params: combination,
  }));
  for (const variant of variants) {
    const refusal = refusedParam(runtime.params, { ...params, ...variant.params });
    if (refusal)
      return refused("invalid_params", `${matrixName.replace("the", "The")}: ${refusal}`);
  }
  return { ok: true, variants };
}

/**
 * The rows of a fixed dataset, or the rows that a query dataset resolves now, kept for the run. A
 * query dataset copies captured text, so it needs a caller that may copy it.
 */
async function datasetRows(
  projectId: string,
  datasetId: string,
  { startedBy, mayCopyContent }: Pick<StartEvalRun, "startedBy" | "mayCopyContent">,
  { datasets, traces }: ExperimentDeps,
): Promise<{ ok: true; rows: EvalCase[] } | Refusal> {
  const dataset = await datasets.get(projectId, datasetId);
  if (!dataset) return refused("not_found", "There is no such dataset.");
  if (!isQueryKind(dataset.query)) {
    return { ok: true, rows: await datasets.rows(projectId, datasetId) };
  }
  const resolved = await resolveDataset(projectId, dataset.query, traces, { mayCopyContent });
  if (!resolved.ok) {
    const reason: StartRefusal =
      resolved.reason === "no_rows" || resolved.reason === "not_a_query"
        ? "no_cases"
        : resolved.reason;
    return refused(reason, `The dataset "${dataset.name}": ${resolved.message}`);
  }
  return {
    ok: true,
    rows: await datasets.keepResolved(projectId, datasetId, resolved.rows, startedBy),
  };
}

const NO_TRACE_CONSENT =
  "A row of the dataset is a copy of a trace. An eval of an MCP server uses the text of traces only when a person turned on content reading in the settings of the project. Turn it on, or write the rows by hand.";

async function fromTraces(
  projectId: string,
  rows: readonly EvalCase[],
  added: readonly NewRow[],
  { mcpServers }: ExperimentDeps,
): Promise<boolean> {
  if (added.some((row) => row.kind === "trace" && row.turnId !== null)) return true;
  const ids = rows.flatMap(({ versions }) => versions.map(({ id }) => id));
  return ids.length > 0 && (await mcpServers?.hasTraceRows(projectId, ids)) !== false;
}

/** A dataset of the project by its id, else by its name. */
async function findDatasetId(
  projectId: string,
  wanted: string,
  { datasets }: ExperimentDeps,
): Promise<string | null> {
  const byId = z.uuid().safeParse(wanted).success ? await datasets.get(projectId, wanted) : null;
  return (byId ?? (await datasets.getByName(projectId, wanted)))?.id ?? null;
}

/** The size of a run that is over the limit, and what makes it smaller. */
function tooManyTrials(
  count: number,
  { rows, variants, trials }: { rows: number; variants: number; trials: number },
  matrixName: string,
): string {
  const size = [counted(rows, "row"), ...(variants > 0 ? [counted(variants, "variant")] : [])];
  const smaller = [
    ...(trials > 1 ? ["fewer trials"] : []),
    ...(rows > 1 ? ["fewer rows"] : []),
    ...(variants > 1 ? [`fewer values in ${matrixName}`] : []),
  ];
  const last = smaller.pop();
  const advice = smaller.length > 0 ? `${smaller.join(", ")} or ${last}` : last;
  return `The run has ${count} trials: ${[...size, counted(trials, "trial")].join(" × ")}. A run has at most ${MAX_EXPERIMENT_TRIALS}. Use ${advice}.`;
}

function counted(count: number, word: string): string {
  return `${count} ${word}${count === 1 ? "" : "s"}`;
}

/** What the run changed, as a record: no captured text. */
function changesOf(changes: EvalRunChanges, datasetId: string): RunChanges {
  return {
    ...(changes.dataset === undefined ? {} : { datasetId }),
    ...(changes.rows === undefined ? {} : { addedRows: changes.rows.length }),
    ...(changes.scorers === undefined ? {} : { scorers: true }),
    ...(changes.sandboxVersion === undefined ? {} : { sandboxVersionId: changes.sandboxVersion }),
    ...(changes.params === undefined ? {} : { params: changes.params }),
    ...(changes.matrix === undefined ? {} : { matrix: changes.matrix }),
    ...(changes.trials === undefined ? {} : { trials: changes.trials }),
    ...(changes.prompts === undefined ? {} : { prompts: changes.prompts }),
  };
}

function logEvalRun(experiment: Experiment, trials: number): void {
  logger.info(
    {
      project_id: experiment.projectId,
      experiment_id: experiment.id,
      eval_id: experiment.evalId,
      cases: experiment.caseVersions.length,
      variants: experiment.variants.length,
      trials,
    },
    "eval run started",
  );
}

type Refusal = Extract<StartExperimentResult, { ok: false }>;

function refused(reason: StartRefusal, message: string): Refusal {
  return { ok: false, reason, message };
}
