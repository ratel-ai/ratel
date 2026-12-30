import { formatPercent } from "@/lib/synthesis/traces/v2/format";
import { PART_TITLES } from "./map-model";
import { harnessPartHref } from "./paths";
import { type Change, isProven, pointsOf } from "./shapley";
import type { HarnessShares, MeasuredShares } from "./shares";
import type { CandidateKind } from "./types";

/** What each part adds to the overall score, in the words of the Harness pages. Pure. */

export type ChangeView = {
  /** As "+21 points". */
  text: string;
  /** As "+10 to +33". */
  interval: string;
  /** False: the interval contains 0. */
  proven: boolean;
  /** In points, to draw. */
  points: number;
  low: number;
  high: number;
};

export type PartShareView = {
  part: CandidateKind;
  title: string;
  href: string;
  share: ChangeView;
  /** What the part adds when the other new part is there. */
  onTop: ChangeView & { label: string };
};

export type SharesView = {
  /** Null: no measurement ended with a result. */
  result: {
    before: string;
    after: string;
    /** As "Overall score 47% to 77%: prompt +21 points, playbook +9 points". */
    summary: string;
    gain: ChangeView;
    parts: PartShareView[];
    /** The pass rate of each version, from the oldest agent to the newest. */
    versions: Array<{ name: string; rate: string; count: string }>;
    /** What the numbers are about. */
    about: string;
    stale: string | null;
  } | null;
  /** The gain of each improved part in its own run, while there is no result. */
  gains: Array<{ title: string; href: string; text: string }>;
  /** What a person can do next. Null: the numbers say it all. */
  next: string | null;
  running: string | null;
  problem: string | null;
  canMeasure: boolean;
  /** What a measurement needs at most. */
  limit: string;
};

const NAMES: Record<CandidateKind, string> = { prompt: "prompt", playbook: "playbook" };

export function sharesView(projectId: string, shares: HarnessShares): SharesView {
  const { result, gains, open, problem, canMeasure, maxAgentAnswers, stale } = shares;
  return {
    result: result && resultView(projectId, result, stale),
    gains: result
      ? []
      : gains.map(({ part, before, after }) => ({
          title: PART_TITLES[part],
          href: harnessPartHref(projectId, part),
          text: `${formatPercent(before)} to ${formatPercent(after)} of the test cases of its own run (${pointsText(
            Math.round(after * 100) - Math.round(before * 100),
          )}).`,
        })),
    next: result ? null : nextOf(shares),
    running: open
      ? `Measuring what each part adds: ${open.answers} agent answers asked for until now, at most ${maxAgentAnswers}.`
      : null,
    problem,
    canMeasure,
    limit: `It needs at most ${maxAgentAnswers} agent answers, and less when earlier scores can be used again.`,
  };
}

function nextOf({ gains, canMeasure }: HarnessShares): string | null {
  if (canMeasure) {
    return "Each gain is from its own run, so the two do not add up. Measure both parts on the same cases to see what each one adds.";
  }
  const [only, second] = gains;
  if (!only || second) return null;
  const other = only.part === "prompt" ? "playbook" : "prompt";
  return `Only the ${NAMES[only.part]} has an improved version. Improve the ${other} too, and then you can measure what each part adds.`;
}

function resultView(
  projectId: string,
  result: MeasuredShares,
  stale: CandidateKind | null,
): NonNullable<SharesView["result"]> {
  const { before, after, cases, versions } = result;
  const points = pointsOf(
    result.shares.map(({ change }) => change),
    result,
  );
  const parts = result.shares.map((share, index): PartShareView => {
    const { part } = share;
    const other = part === "prompt" ? "playbook" : "prompt";
    const onTop = result.onTop.find((one) => one.part === part) ?? share;
    return {
      part,
      title: PART_TITLES[part],
      href: harnessPartHref(projectId, part),
      share: changeView(share, points[index]),
      onTop: { ...changeView(onTop), label: `With the new ${NAMES[other]} in place` },
    };
  });
  const [from, to] = [formatPercent(before), formatPercent(after)];
  return {
    before: from,
    after: to,
    summary: `Overall score ${from} to ${to}: ${parts
      .map(({ part, share }) => `${NAMES[part]} ${share.text}`)
      .join(", ")}`,
    gain: changeView(result.gain, Math.round(after * 100) - Math.round(before * 100)),
    parts,
    versions: versions.map((one) => ({
      name:
        one.parts.length === 0
          ? "Before Harness"
          : one.parts.length > 1
            ? "Both"
            : `New ${one.parts[0]} only`,
      rate: one.passRate === null ? "–" : formatPercent(one.passRate),
      count: `${one.passed} of ${one.scored}`,
    })),
    about: `SHAP values on ${cases} test cases that no training used. They are about these cases, not about live traffic.`,
    stale: stale && `Out of date: the ${NAMES[stale]} changed after this measurement.`,
  };
}

function changeView({ change, low, high }: Change, shown = Math.round(change * 100)): ChangeView {
  const [from, to] = [Math.round(low * 100), Math.round(high * 100)];
  return {
    text: pointsText(shown),
    interval: `${signed(from)} to ${signed(to)}`,
    proven: isProven({ low, high }),
    points: shown,
    low: from,
    high: to,
  };
}

function pointsText(points: number): string {
  return `${signed(points)} ${Math.abs(points) === 1 ? "point" : "points"}`;
}

function signed(points: number): string {
  if (points === 0) return "0";
  return `${points > 0 ? "+" : "\u2212"}${Math.abs(points)}`;
}
