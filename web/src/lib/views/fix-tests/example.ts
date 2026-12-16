import type { CaseOutcome } from "./domain/result";
import type { FixTestView } from "./facts";

/**
 * The example at the top of a tested fix's panel (RTL-2306): one case that the fix changes, with
 * its input, the agent's answer on the baseline (current) and on the candidate. The case is the
 * first fixed one, else the first regressed one: the answer a reviewer must see first. These are
 * eval cases that the project saved, as its eval pages show them. Each text is cut.
 */

/** The characters of each text that the panel shows. */
export const EXAMPLE_CHARS = 1_200;

/** The fields that hold the text of an input or an answer, in order. */
const TEXT_FIELDS = ["text", "question", "input", "message", "content", "output", "answer"];

export type FixExample = {
  caseName: string;
  change: CaseOutcome["change"];
  input: string | null;
  current: string | null;
  /** Null when the candidate has no trial for the case. */
  candidate: string | null;
  candidateHref: string | null;
};

export type ExampleDeps = {
  caseVersion(versionId: string): Promise<{ input: unknown } | null>;
  trialEvidence(projectId: string, trialId: string): Promise<{ output: unknown } | null>;
};

export async function fixTestExample(
  projectId: string,
  test: Pick<FixTestView, "state" | "cases" | "caseTrials" | "trialLinks">,
  deps: ExampleDeps,
): Promise<FixExample | null> {
  if (test.state !== "done") return null;
  const picked = exampleCase(test.cases);
  if (!picked) return null;
  const trials = test.caseTrials[picked.caseId];
  if (!trials) return null;
  const [version, before, after] = await Promise.all([
    deps.caseVersion(trials.versionId),
    trials.baseline ? deps.trialEvidence(projectId, trials.baseline) : null,
    trials.candidate ? deps.trialEvidence(projectId, trials.candidate) : null,
  ]);
  return {
    caseName: picked.name,
    change: picked.change,
    input: textOf(version?.input ?? null, EXAMPLE_CHARS),
    current: textOf(before?.output ?? null, EXAMPLE_CHARS),
    candidate: textOf(after?.output ?? null, EXAMPLE_CHARS),
    candidateHref: test.trialLinks[picked.caseId] ?? null,
  };
}

/** The first fixed case, else the first regressed one; null when no case changed. */
export function exampleCase(cases: readonly CaseOutcome[]): CaseOutcome | null {
  return (
    cases.find((one) => one.change === "fixed") ??
    cases.find((one) => one.change === "regressed") ??
    null
  );
}

/** A value as text: a string, the first text field of an object, else its JSON; cut at `max`. */
export function textOf(value: unknown, max: number): string | null {
  if (value === null || value === undefined) return null;
  let text: string;
  if (typeof value === "string") text = value;
  else if (typeof value === "object" && !Array.isArray(value)) {
    const record = value as Record<string, unknown>;
    const field = TEXT_FIELDS.find((key) => typeof record[key] === "string");
    text = field ? (record[field] as string) : JSON.stringify(value);
  } else text = JSON.stringify(value);
  text = text.trim();
  if (!text) return null;
  return text.length > max ? `${text.slice(0, max)}…` : text;
}
