import { asText } from "../eval-run/model";

/**
 * An eval run against its baseline, from evals_compare's data (lib/mcp/operations/evals.ts
 * comparisonView): the verdict, the cases that got better, worse or stayed the same, and the
 * totals of each scorer in both runs. Plain data, tested without a DOM.
 */

export type Verdict = "regressed" | "improved" | "unchanged" | "inconclusive";
export type Change = Verdict | "added" | "removed" | "excluded";
export type Status = "pass" | "fail" | "invalid";
type Counts = { pass: number; fail: number; invalid: number; open: number };

export type CaseSide = { status: Status; counts: Counts; output: string | null };
export type ComparedCase = {
  caseId: string;
  name: string;
  change: Change;
  baseline: CaseSide | null;
  candidate: CaseSide | null;
};

export type ScorerTotal = {
  evalName: string;
  name: string;
  gating: boolean;
  baseline: { pass: number; fail: number; passRate: number | null } | null;
  candidate: { pass: number; fail: number; passRate: number | null };
  delta: number | null;
};

/** The groups of cases in the order a person reads them: worse first. */
export const GROUPS = [
  { change: "regressed", title: "Worse", tone: "danger" },
  { change: "improved", title: "Better", tone: "success" },
  { change: "added", title: "New cases", tone: "info" },
  { change: "removed", title: "Removed cases", tone: "neutral" },
  { change: "excluded", title: "Not compared", tone: "warning" },
  { change: "inconclusive", title: "Inconclusive", tone: "warning" },
] as const;

export type CompareModel = {
  verdict: Verdict;
  rule: string;
  baselineRunId: string;
  candidateRunId: string;
  baselinePinned: boolean;
  /** The changed cases, by change. */
  changed: Record<string, ComparedCase[]>;
  unchanged: Array<{ caseId: string; name: string; status: Status | null }>;
  counts: { regressed: number; improved: number; unchanged: number; other: number };
  scorers: ScorerTotal[];
  excludedMessage: string | null;
  contentWithheld: boolean;
};

type Raw = Record<string, unknown>;
type RawSide = { status: Status; counts: Counts; output: unknown } | null;

const isRaw = (value: unknown): value is Raw =>
  value !== null && typeof value === "object" && !Array.isArray(value);

const sideOf = (side: RawSide): CaseSide | null =>
  side ? { status: side.status, counts: side.counts, output: asText(side.output) } : null;

/** Null when the data is not a comparison. */
export function readComparison(data: unknown): CompareModel | null {
  if (!isRaw(data) || typeof data.verdict !== "string" || !Array.isArray(data.changedCases))
    return null;
  const cases = (data.changedCases as Array<Raw & { baseline: RawSide; candidate: RawSide }>).map(
    (row): ComparedCase => ({
      caseId: String(row.caseId),
      name: String(row.name),
      change: row.change as Change,
      baseline: sideOf(row.baseline),
      candidate: sideOf(row.candidate),
    }),
  );
  const changed: Record<string, ComparedCase[]> = {};
  for (const row of cases) (changed[row.change] ??= []).push(row);
  const unchanged = Array.isArray(data.unchangedCases)
    ? (data.unchangedCases as CompareModel["unchanged"])
    : [];
  const regressed = changed.regressed?.length ?? 0;
  const improved = changed.improved?.length ?? 0;
  return {
    verdict: data.verdict as Verdict,
    rule: String(data.rule ?? ""),
    baselineRunId: String(data.baselineRunId ?? ""),
    candidateRunId: String(data.candidateRunId ?? ""),
    baselinePinned: data.baselinePinned === true,
    changed,
    unchanged,
    counts: {
      regressed,
      improved,
      unchanged: unchanged.length,
      other: cases.length - regressed - improved,
    },
    // A server from before the scorer totals sends none: the view leaves the table out.
    scorers: Array.isArray(data.scorers) ? (data.scorers as ScorerTotal[]) : [],
    excludedMessage: typeof data.excludedMessage === "string" ? data.excludedMessage : null,
    contentWithheld: data.contentWithheld === true,
  };
}

/** "3/4" for a side's scorer total; a dash with no side. */
export function passOf(side: { pass: number; fail: number } | null): string {
  return side ? `${side.pass}/${side.pass + side.fail}` : "–";
}
