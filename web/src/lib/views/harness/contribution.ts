import { bootstrapInterval } from "@/lib/synthesis/match-quality/replay";
import type { ArmName, CaseResult } from "./types";

/** What each candidate adds, and which cases it changed. Pure. */

type Arm = { arm: ArmName; caseResults: readonly CaseResult[] | null };

/** A change of the pass rate, with its 95% interval. */
export type Share = { share: number; low: number; high: number };
export type Contribution = {
  /** The cases with a valid result in each of the four arms. Only these count. */
  cases: number;
  prompt: Share;
  playbook: Share;
};

/**
 * The part of the gain that comes from each candidate. A candidate can help less, or more, beside
 * the other one, so its share is the mean of what it adds alone and what it adds to the other. The
 * two shares add up to the gain of `both` over the baseline. The interval is a paired bootstrap over
 * the cases: `seed` makes it the same each time. Null: an arm is missing, or no case is valid in all.
 */
export function contributionOf(arms: readonly Arm[], seed: string): Contribution | null {
  const [baseline, prompt, playbook, both] = [
    passesOf(arms, "baseline"),
    passesOf(arms, "prompt"),
    passesOf(arms, "playbook"),
    passesOf(arms, "both"),
  ];
  if (!baseline || !prompt || !playbook || !both) return null;
  // One order, so the same results give the same interval.
  const deltas = [...baseline].toSorted().flatMap(([id, a]) => {
    const [b, c, d] = [prompt.get(id), playbook.get(id), both.get(id)];
    if (b === undefined || c === undefined || d === undefined) return [];
    return [{ prompt: (b - a + (d - c)) / 2, playbook: (c - a + (d - b)) / 2 }];
  });
  if (deltas.length === 0) return null;
  const shareOf = (kind: "prompt" | "playbook"): Share => {
    const own = deltas.map((delta) => delta[kind]);
    const share = own.reduce((sum, delta) => sum + delta, 0) / own.length;
    return { share, ...bootstrapInterval(own, `${seed}:${kind}`) };
  };
  return { cases: deltas.length, prompt: shareOf("prompt"), playbook: shareOf("playbook") };
}

/** The cases that an arm turned from fail to pass, and from pass to fail, against the baseline. */
export function changedCases(
  arms: readonly Arm[],
  arm: ArmName,
): { better: string[]; worse: string[] } | null {
  return comparedCases(arms, "baseline", arm);
}

/** The cases that passed in `to` and failed in `from`, and the other way round. */
export function comparedCases(
  arms: readonly Arm[],
  from: ArmName,
  to: ArmName,
): { better: string[]; worse: string[] } | null {
  const [before, after] = [passesOf(arms, from), passesOf(arms, to)];
  if (!before || !after) return null;
  const changed = (by: number) =>
    [...before].flatMap(([id, passed]) => ((after.get(id) ?? passed) - passed === by ? [id] : []));
  return { better: changed(1), worse: changed(-1) };
}

/** 1 for a pass and 0 for a fail, by case. An invalid case is not in it. Null: the arm has no results. */
function passesOf(arms: readonly Arm[], arm: ArmName): Map<string, number> | null {
  const results = arms.find((one) => one.arm === arm)?.caseResults;
  if (!results) return null;
  return new Map(
    results.flatMap(({ caseId, result }) =>
      result === "invalid" ? [] : [[caseId, result === "pass" ? 1 : 0] as const],
    ),
  );
}
