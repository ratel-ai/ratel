import { currentVersion as currentCase } from "@/lib/views/evals/domain/case";
import { type CompareRefusal, compare } from "@/lib/views/evals/domain/compare";
import {
  combinations,
  currentVersion,
  datasetOf,
  type EvalScorer,
  type EvalVersion,
} from "@/lib/views/evals/domain/eval";
import type { Counts, Experiment } from "@/lib/views/evals/domain/experiment";
import { compareFigures } from "@/lib/views/evals/domain/run-figures";
import { isMcpTarget } from "@/lib/views/evals/domain/target";
import { startEachEvalRun } from "@/lib/views/evals/eval-runs";
import type { ExperimentDeps } from "@/lib/views/evals/experiments";
import type { SandboxVersionSummary } from "@/lib/views/sandboxes";
import type { EvalTarget } from "../selection/select";
import type { CheckRun, EvalRuns } from "./check";
import type { RunComparison } from "./comment";

/**
 * The evals of a project as the selection reads them, and their runs, over the eval core. A run of
 * a check starts as `github`, with the eval's own rows and params, on one version.
 */

/** How far back a finished run on the before version is looked for. */
const REUSE_WINDOW = 200;
/**
 * A finished run is reused as the before run only when at most this share of its trials is
 * invalid: invalid trials (a refused or broken sandbox run) say nothing about the agent.
 */
export const MAX_REUSED_INVALID_SHARE = 0.2;

/** Each eval with the tools its rows and scorers name, and its rows. */
export async function evalTargets(
  projectId: string,
  deps: Pick<ExperimentDeps, "evals" | "datasets">,
): Promise<EvalTarget[]> {
  const targets: EvalTarget[] = [];
  for (const definition of await deps.evals.list(projectId)) {
    // A check compares two versions of an agent: an eval of an MCP server runs no agent of the code.
    if (isMcpTarget(currentVersion(definition).target)) continue;
    const rows = (await deps.datasets.rows(projectId, datasetOf(definition))).map((row) => ({
      id: row.id,
      tools: [...new Set((currentCase(row)?.toolFixtures ?? []).map((one) => one.tool))],
    }));
    const tools = new Set([
      ...rows.flatMap((row) => row.tools),
      ...currentVersion(definition).scorers.flatMap(scorerTools),
    ]);
    targets.push({
      id: definition.id,
      name: definition.name,
      sandbox: currentVersion(definition).sandboxName,
      tools: [...tools],
      rows,
    });
  }
  return targets;
}

/** The runs of the evals, on the eval core. */
export function evalRuns(
  deps: ExperimentDeps,
  context: {
    organizationOf(projectId: string): Promise<string | null>;
    mayCopyContent(projectId: string): Promise<boolean>;
  },
): EvalRuns {
  return {
    async finished(projectId, evalId, versionId) {
      const definition = (await deps.evals.list(projectId)).find((one) => one.id === evalId);
      if (!definition) return null;
      const version = currentVersion(definition);
      const runtime = await deps.sandboxes.getVersion(projectId, versionId);
      if (!runtime) return null;
      const candidates = (await deps.experiments.list(projectId, REUSE_WINDOW)).filter(
        (one) =>
          one.evalId === evalId &&
          one.sandboxVersionId === versionId &&
          one.state === "completed" &&
          one.evalVersions.some((frozen) => frozen.versionId === version.id) &&
          asDefined(one, version, runtime),
      );
      if (candidates.length === 0) return null;
      const counts = await deps.experiments.counts(candidates.map(({ id }) => id));
      // The newest first, as the list gives them.
      const valid = candidates.find((one) => reusable(counts.get(one.id)));
      return valid?.id ?? null;
    },
    async start(projectId, evalIds, versionId, name) {
      const organizationId = await context.organizationOf(projectId);
      if (!organizationId) {
        return evalIds.map((evalId) => ({ evalId, experimentId: null, error: "no organization" }));
      }
      // The selection has no eval of another sandbox (`check.ts`), but an edit since then can move
      // one. It would run on its own runtime on both sides: paid runs that compare nothing.
      const version = await deps.sandboxes.getVersion(projectId, versionId);
      const definitions = await deps.evals.list(projectId);
      const sandboxOf = (evalId: string) => {
        const found = definitions.find((one) => one.id === evalId);
        return found ? currentVersion(found).sandboxName : null;
      };
      const other = evalIds.filter((evalId) => {
        const own = sandboxOf(evalId);
        return version !== null && own !== null && own !== version.name;
      });
      const runnable = evalIds.filter((evalId) => !other.includes(evalId));
      const skipped = other.map((evalId) => ({
        evalId,
        experimentId: null,
        error: `the eval runs on the sandbox ${sandboxOf(evalId)}`,
      }));
      if (runnable.length === 0) return skipped;
      const result = await startEachEvalRun(
        { organizationId, projectId },
        {
          evals: runnable,
          startedBy: "github",
          mayCopyContent: await context.mayCopyContent(projectId),
          name,
          changes: { sandboxVersion: versionId },
        },
        deps,
      );
      if (!result.ok) {
        return [
          ...runnable.map((evalId) => ({ evalId, experimentId: null, error: result.message })),
          ...skipped,
        ];
      }
      return [
        ...result.runs.map((run) =>
          run.ok
            ? { evalId: run.evalId, experimentId: run.experiment.id, error: null }
            : { evalId: run.evalId, experimentId: null, error: run.message },
        ),
        ...skipped,
      ];
    },
    async state(projectId, experimentId) {
      return (await deps.experiments.get(projectId, experimentId))?.state ?? null;
    },
  };
}

/** The comparison of a run's before and after experiments, with its figures; null while one of them runs. */
export function compareRun(deps: Pick<ExperimentDeps, "experiments">) {
  return async (
    projectId: string,
    run: CheckRun,
  ): Promise<RunComparison | CompareRefusal | null> => {
    if (!run.before || !run.after) return null;
    const [before, after] = await Promise.all([
      deps.experiments.get(projectId, run.before),
      deps.experiments.get(projectId, run.after),
    ]);
    if (!before || !after) return null;
    if (before.state !== "completed" || after.state !== "completed") return null;
    const [beforeTrials, afterTrials] = await Promise.all([
      deps.experiments.trials(before.id),
      deps.experiments.trials(after.id),
    ]);
    const comparison = compare(
      { experiment: before, trials: beforeTrials },
      { experiment: after, trials: afterTrials },
    );
    if (!comparison.ok) return comparison;
    const variants = Math.max(before.variants.length, after.variants.length);
    return {
      ...comparison,
      figures:
        variants > 1 ? { variants } : compareFigures(beforeTrials, afterTrials, comparison.cases),
    };
  };
}

/**
 * Whether a run measured what a run of the check would measure: the params that the agent got, the
 * variants, the trials and the rows of the eval, with its own scorers and the live prompts. It reads
 * what the run froze, not what its start asked for: the CLI, the API and the console also send
 * values that change nothing.
 */
function asDefined(
  { params, variants, trialsPerCase, datasetId, changes }: Experiment,
  version: EvalVersion,
  runtime: Pick<SandboxVersionSummary, "params">,
): boolean {
  const defaults = Object.fromEntries(
    runtime.params.flatMap((param) =>
      param.default === null ? [] : [[param.name, param.default]],
    ),
  );
  /** The params of each variant; of the run itself with no matrix. */
  const measured = (base: Record<string, unknown>, own: ReadonlyArray<Record<string, unknown>>) =>
    (own.length > 0 ? own : [{}])
      .map((one) => paramsKey({ ...defaults, ...base, ...one }))
      .sort()
      .join("\n");
  const matrix = combinations(version.matrix);
  return (
    variants.length === matrix.length &&
    measured(
      params,
      variants.map((one) => one.params),
    ) === measured(version.params, matrix) &&
    trialsPerCase === version.trials &&
    datasetId === version.datasetId &&
    !changes.addedRows &&
    !changes.scorers &&
    Object.keys(changes.prompts ?? {}).length === 0
  );
}

/** The order of the keys does not matter. */
function paramsKey(params: Record<string, unknown>): string {
  return JSON.stringify(Object.entries(params).sort(([left], [right]) => (left < right ? -1 : 1)));
}

/** A run with scored trials and few invalid ones. */
function reusable(counts: Counts | undefined): boolean {
  if (!counts) return false;
  const total = counts.pass + counts.fail + counts.invalid;
  return total > 0 && counts.open === 0 && counts.invalid / total <= MAX_REUSED_INVALID_SHARE;
}

/** The tools a scorer names: an expected tool, or a check on the tools called. */
function scorerTools(scorer: EvalScorer): string[] {
  const tool = scorer.ref?.source === "predefined" ? scorer.ref.settings.tool : undefined;
  const definition = scorer.definition as { kind: string; config?: Record<string, unknown> };
  const checked =
    definition.kind === "check" && definition.config?.path === "tools"
      ? definition.config.value
      : undefined;
  return [tool, checked].filter((one): one is string => typeof one === "string");
}
