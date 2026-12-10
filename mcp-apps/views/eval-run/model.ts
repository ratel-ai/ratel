import { paramsText } from "@/lib/views/evals/eval-page";

/**
 * One eval run as the console's run page draws it (lib/views/evals/run-page.ts): a row for each
 * case with its input and expected output, then for each variant the output, its trials, and a
 * column for each scorer. Read from evals_get_run's data (lib/mcp/operations/evals.ts runView,
 * suiteView, runFields). Plain data, so it is tested without a DOM.
 */

export type TrialResult = "pass" | "fail" | "invalid";
export type Counts = { pass: number; fail: number; invalid: number; open: number };
export type ScorerCell = { pass: number; rated: number };

export type RunTrial = { trialId: string; index: number; result: TrialResult | null };

export type RunCell = {
  variant: number;
  /** The output of the first trial that has one, as text. Null when none has. */
  output: string | null;
  counts: Counts;
  /** By scorer name. A scorer with no result in the cell is not there. */
  scorers: Record<string, ScorerCell>;
  trials: RunTrial[];
};

export type RunRow = {
  caseId: string;
  name: string;
  /** Null when the content rule withholds it. */
  input: string | null;
  expectedOutput: string | null;
  cells: RunCell[];
};

export type RunVariant = {
  index: number;
  /** "model=haiku, tone=formal"; "This run" for a run with no matrix. */
  label: string;
  score: number | null;
  counts: Counts;
};

export type RunModel = {
  runId: string;
  evalId: string | null;
  state: "running" | "completed";
  at: string;
  sandboxName: string;
  score: number | null;
  counts: Counts;
  /** The score against the pinned baseline, in points of 0 to 1. Null with no delta. */
  delta: number | null;
  /** Why there is no delta, as the tool says it. */
  deltaNote: string | null;
  baselineRunId: string | null;
  isBaseline: boolean;
  variants: RunVariant[];
  scorers: Array<{ name: string; gating: boolean }>;
  rows: RunRow[];
  contentWithheld: boolean;
};

type Raw = Record<string, unknown>;
type RawTrial = {
  trialId: string;
  index: number;
  variant?: number;
  result: TrialResult | null;
  output: unknown;
  scorers?: Array<{ name: string; gating: boolean; status: string }>;
};
type RawCase = {
  caseId: string;
  name: string;
  input: unknown;
  expectedOutput?: unknown;
  trials?: RawTrial[];
};

const EMPTY: Counts = { pass: 0, fail: 0, invalid: 0, open: 0 };

/** A JSON value as one line of text; null stays null. */
export function asText(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  return typeof value === "string" ? value : JSON.stringify(value);
}

function countOf(trials: readonly Pick<RawTrial, "result">[]): Counts {
  const counts = { ...EMPTY };
  for (const { result } of trials) counts[result ?? "open"] += 1;
  return counts;
}

function isRaw(value: unknown): value is Raw {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** Null when the data is not an eval run. */
export function readRun(data: unknown): RunModel | null {
  if (!isRaw(data) || typeof data.runId !== "string" || !Array.isArray(data.cases)) return null;
  const cases = data.cases as RawCase[];
  const allTrials = cases.flatMap((one) => one.trials ?? []);
  const declared = Array.isArray(data.variants)
    ? (data.variants as Array<{ index: number; params: Raw }>)
    : [];
  const matrix = declared.length > 0;
  const run = isRaw(data.run) ? (data.run as { score: number | null; variants?: unknown }) : null;
  const scored = Array.isArray(run?.variants)
    ? (run.variants as Array<{ index: number | null; score: number | null }>)
    : [];
  const variants = (matrix ? declared : [{ index: 0, params: {} }]).map((variant) => ({
    index: variant.index,
    label: matrix ? paramsText(variant.params) : "This run",
    score: matrix
      ? (scored.find((one) => (one.index ?? 0) === variant.index)?.score ?? null)
      : (run?.score ?? null),
    counts: countOf(allTrials.filter((trial) => (trial.variant ?? 0) === variant.index)),
  }));
  const evals = Array.isArray(data.evals)
    ? (data.evals as Array<{
        score: number | null;
        scorers?: Array<{ name: string; gating: boolean }>;
      }>)
    : [];
  const scorers = scorerColumns(evals, allTrials);
  const delta = isRaw(data.runDelta) ? (data.runDelta.score as number | null) : null;
  const refusal = isRaw(data.runDeltaRefusal) ? String(data.runDeltaRefusal.message ?? "") : null;
  const baselineRunId = typeof data.baselineRunId === "string" ? data.baselineRunId : null;
  return {
    runId: data.runId,
    evalId: typeof data.evalId === "string" ? data.evalId : null,
    state: data.state === "running" ? "running" : "completed",
    at: String(data.createdAt ?? ""),
    sandboxName: String(data.sandboxName ?? ""),
    // A suite run (no single eval) has its score on its one eval when it has one.
    score: run ? run.score : evals.length === 1 ? (evals[0]?.score ?? null) : null,
    counts: isRaw(data.counts) ? { ...EMPTY, ...(data.counts as Counts) } : countOf(allTrials),
    delta: typeof delta === "number" ? delta : null,
    deltaNote: refusal || null,
    baselineRunId,
    // The baseline itself has no baselineRunId: evals_get_run says it is the baseline.
    isBaseline: data.isBaseline === true,
    variants,
    scorers,
    contentWithheld: data.contentWithheld === true,
    rows: cases.map((row) => {
      const trials = row.trials ?? [];
      return {
        caseId: row.caseId,
        name: row.name,
        input: asText(row.input),
        expectedOutput: asText(row.expectedOutput),
        cells: variants.map(({ index }) => {
          const cell = trials
            .filter((trial) => (trial.variant ?? 0) === index)
            .sort((a, b) => a.index - b.index);
          return {
            variant: index,
            output: asText(
              cell.find(({ output }) => output !== null && output !== undefined)?.output,
            ),
            counts: countOf(cell),
            scorers: scorerCells(cell, scorers),
            trials: cell.map(({ trialId, index: at, result }) => ({ trialId, index: at, result })),
          };
        }),
      };
    }),
  };
}

/** The scorers of the run's evals, then any a trial has that they do not. Gating when one says so. */
function scorerColumns(
  evals: ReadonlyArray<{ scorers?: Array<{ name: string; gating: boolean }> }>,
  trials: readonly RawTrial[],
) {
  const columns = new Map<string, { name: string; gating: boolean }>();
  const add = ({ name, gating }: { name: string; gating: boolean }) =>
    columns.set(name, { name, gating: gating || (columns.get(name)?.gating ?? false) });
  for (const one of evals) for (const scorer of one.scorers ?? []) add(scorer);
  for (const trial of trials) for (const scorer of trial.scorers ?? []) add(scorer);
  return [...columns.values()];
}

/** As run-page.ts: a trial whose agent failed (a fail with no scorer result) fails every column. */
function scorerCells(
  trials: readonly RawTrial[],
  columns: ReadonlyArray<{ name: string }>,
): Record<string, ScorerCell> {
  const cells: Record<string, ScorerCell> = {};
  const cellOf = (name: string) => {
    cells[name] ??= { pass: 0, rated: 0 };
    return cells[name];
  };
  for (const { result, scorers = [] } of trials) {
    if (result === "fail" && scorers.length === 0) {
      for (const { name } of columns) cellOf(name).rated += 1;
      continue;
    }
    for (const { name, status } of scorers) {
      const cell = cellOf(name);
      if (status === "pass") cell.pass += 1;
      if (status !== "not_scored") cell.rated += 1;
    }
  }
  return cells;
}
