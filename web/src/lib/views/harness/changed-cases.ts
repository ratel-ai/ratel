import type { ArmName, CaseResult } from "./types";

type Arm = { arm: ArmName; caseResults: readonly CaseResult[] | null };

/** The cases that an arm turned from fail to pass, and from pass to fail, against the baseline. Pure. */
export function changedCases(
  arms: readonly Arm[],
  arm: ArmName,
): { better: string[]; worse: string[] } | null {
  const [before, after] = [passesOf(arms, "baseline"), passesOf(arms, arm)];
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
