import type { CaseVersion } from "./domain/case";
import {
  type Counts,
  countTrials,
  type Experiment,
  type Trial,
  type Variant,
} from "./domain/experiment";
import { type FigureTexts, figuresByVariant, figureTexts } from "./domain/run-figures";
import { runScore } from "./domain/suite";
import { paramsText } from "./eval-page";
import { preview } from "./page-model";
import { trialHref } from "./paths";

/**
 * One run of one eval as a grid (decision `runs-per-eval`): a row for each frozen row of the
 * dataset with its input and expected output, then for each variant the output and a column for
 * each scorer. A run with no matrix has one variant. A matrix run shows its variants side by side,
 * with their param values in the header. Plain data.
 */

export type RunVariantColumn = {
  index: number;
  /** "model=haiku, tone=formal". "This run" for a run with no matrix. */
  label: string;
  params: Record<string, unknown>;
  score: number | null;
  counts: Counts;
  /** The cost and the time of one run of the agent. */
  figures: FigureTexts;
};

export type ScorerCell = { pass: number; rated: number };

export type RunTrialLink = {
  trialId: string;
  index: number;
  result: Trial["result"];
  href: string;
};

export type RunVariantCell = {
  variant: number;
  /** The output of the first trial that has one, cut. Null when none has. */
  output: string | null;
  counts: Counts;
  /** By the scorer name. A scorer with no result in the cell is not there. */
  scorers: Record<string, ScorerCell>;
  trials: RunTrialLink[];
};

export type RunGridRow = {
  caseId: string;
  versionId: string;
  name: string;
  /** Cut. Empty when the row version is gone. Null when the content rule withholds it. */
  input: string | null;
  expectedOutput: string | null;
  cells: RunVariantCell[];
};

export type RunPageModel = {
  projectId: string;
  evalId: string;
  runId: string;
  name: string | null;
  state: Experiment["state"];
  at: string;
  /** Null for a run of an MCP server. */
  sandboxName: string | null;
  sandboxVersionId: string;
  commit: string;
  score: number | null;
  counts: Counts;
  /** Of all the variants: with a matrix, no mean and no median. */
  figures: FigureTexts;
  variants: RunVariantColumn[];
  scorers: Array<{ name: string; gating: boolean }>;
  rows: RunGridRow[];
  /** True when a row from a trace hides its input: the project does not let Ratel read captured text. */
  contentWithheld: boolean;
};

export function runPageModel({
  projectId,
  evalId,
  experiment,
  trials,
  versions,
  outputs,
  readContent = true,
}: {
  projectId: string;
  evalId: string;
  experiment: Experiment;
  trials: readonly Trial[];
  /** The frozen row versions. */
  versions: readonly CaseVersion[];
  /** Outputs by trial id. */
  outputs: ReadonlyMap<string, string>;
  /** The content rule of the project: a row from a trace is captured text. */
  readContent?: boolean;
}): RunPageModel {
  const frozen = experiment.caseVersions.filter(
    (one) => experiment.evalId === evalId || one.evalId === evalId,
  );
  const ofEval = new Set(frozen.map(({ versionId }) => versionId));
  const own = trials.filter(({ caseVersionId }) => ofEval.has(caseVersionId));
  const variants: Variant[] =
    experiment.variants.length > 0 ? experiment.variants : [{ index: 0, params: {} }];
  const matrix = experiment.variants.length > 0;
  const scored = runScore({
    experiment: { ...experiment, caseVersions: frozen },
    trials: own,
  });
  const figures = figuresByVariant({ experiment: { variants }, trials: own });
  const columns = scorerColumns(
    experiment,
    frozen.map(({ versionId }) => versionId),
  );
  const byVersion = new Map(versions.map((version) => [version.id, version]));
  const withheld = (versionId: string) =>
    !readContent && (byVersion.get(versionId)?.sourceTurnId ?? null) !== null;
  return {
    projectId,
    evalId,
    runId: experiment.id,
    name: experiment.name,
    state: experiment.state,
    at: experiment.createdAt.toISOString(),
    sandboxName: experiment.sandboxName,
    sandboxVersionId: experiment.sandboxVersionId,
    commit: experiment.gitCommit.slice(0, 7),
    score: scored.score,
    counts: countTrials(own),
    figures: figureTexts(figures.run),
    variants: variants.map((variant, position) => {
      const ofVariant = own.filter((trial) => trial.variant === variant.index);
      const score = scored.variants.find(
        (one) => (one.variant?.index ?? 0) === variant.index,
      )?.score;
      return {
        index: variant.index,
        label: matrix ? paramsText(variant.params) : "This run",
        params: variant.params,
        score: score?.score ?? null,
        counts: countTrials(ofVariant),
        figures: figureTexts(figures.variants[position].figures),
      };
    }),
    scorers: columns,
    contentWithheld: frozen.some(({ versionId }) => withheld(versionId)),
    rows: frozen.map((row) => {
      const version = byVersion.get(row.versionId);
      const ofRow = own.filter(({ caseVersionId }) => caseVersionId === row.versionId);
      return {
        caseId: row.caseId,
        versionId: row.versionId,
        name: row.name,
        input: withheld(row.versionId) ? null : version ? preview(version.input) : "",
        expectedOutput:
          withheld(row.versionId) || !version?.expectedOutput
            ? null
            : preview(version.expectedOutput),
        cells: variants.map((variant) => {
          const cell = ofRow
            .filter((trial) => trial.variant === variant.index)
            .sort((a, b) => a.index - b.index);
          const output = cell.map(({ id }) => outputs.get(id)).find((one) => one !== undefined);
          return {
            variant: variant.index,
            output: output === undefined ? null : preview(output),
            counts: countTrials(cell),
            scorers: scorerCells(cell, columns),
            trials: cell.map((trial) => ({
              trialId: trial.id,
              index: trial.index,
              result: trial.result,
              href: trialHref(projectId, evalId, experiment.id, trial.id),
            })),
          };
        }),
      };
    }),
  };
}

/** The scorer names of the frozen rows, each one time. Gating when one row has it gating. */
function scorerColumns(experiment: Pick<Experiment, "scorerSnapshots">, versionIds: string[]) {
  const columns = new Map<string, { name: string; gating: boolean }>();
  for (const versionId of versionIds) {
    for (const { name, gating } of experiment.scorerSnapshots[versionId] ?? []) {
      const known = columns.get(name);
      columns.set(name, { name, gating: gating || (known?.gating ?? false) });
    }
  }
  return [...columns.values()];
}

/** A trial whose agent failed (a fail with no scorer result) is a fail of every column. */
function scorerCells(
  trials: readonly Pick<Trial, "result" | "scorers">[],
  columns: ReadonlyArray<{ name: string }>,
): Record<string, ScorerCell> {
  const cells: Record<string, ScorerCell> = {};
  for (const { result, scorers } of trials) {
    if (result === "fail" && scorers.length === 0) {
      for (const { name } of columns) {
        const cell = cells[name] ?? { pass: 0, rated: 0 };
        cells[name] = cell;
        cell.rated += 1;
      }
      continue;
    }
    for (const { name, status } of scorers) {
      const cell = cells[name] ?? { pass: 0, rated: 0 };
      cells[name] = cell;
      if (status === "pass") cell.pass += 1;
      if (status !== "not_scored") cell.rated += 1;
    }
  }
  return cells;
}
