import { changedCases } from "./changed-cases";
import { fmtPercent } from "./percent";
import type { HarnessArmResultRow, HarnessRunRow } from "./schema";
import { separation } from "./separation";
import { MADE_UP_SHARE } from "./thresholds";
import type { CandidateKind, StandInFacts } from "./types";

/**
 * A round that found nothing, but whose test could not tell: the stand-in agent calls a tool that the
 * traces have no answer for, and a model makes the answer up. A lesson that sends the agent to a new
 * fact looks useless there. So the round keeps its best text as "not tested": no score, no advice and
 * no approval (ADR-0039, decision 23). Pure.
 */

export const UNTESTED = "untested";
/** Why nobody can approve it. */
export const NOT_TESTED = "Ratel could not test this text, so you cannot approve it here.";
/** Said when a round found nothing and its test was good. */
export const MISSING_FACT =
  "The agent can also miss a fact. No text can give it: check what the tools return.";

export function isUntested({ outcomeCode }: Pick<HarnessRunRow, "outcomeCode">): boolean {
  return outcomeCode === UNTESTED;
}

/** Why a score that shows no gain says nothing. Null: it counts. */
export function whyUntested({ standIn }: { standIn?: StandInFacts | null }): string | null {
  const share = standIn?.madeUpShare ?? null;
  if (share === null || share < MADE_UP_SHARE) return null;
  return `A model made up ${fmtPercent(share)} of the tool answers in the test, because your traces do not have them. So a text that sends the agent to a new fact can look useless, also when it helps.`;
}

/** The same for the test of a candidate beside the baseline. A gain that the test proves counts. */
export function whyArmsUntested(
  arms: ReadonlyArray<Pick<HarnessArmResultRow, "arm" | "caseResults" | "standIn">>,
): string | null {
  const candidate = arms.find(({ arm }) => arm !== "baseline");
  if (!candidate) return null;
  const changed = changedCases(arms, candidate.arm as CandidateKind);
  if (!changed || separation(changed.better.length, changed.worse.length) === "better") return null;
  return whyUntested(candidate);
}

/** The arms that say something: none of a run that could not test. */
export function countedArms<Arm>(
  run: Pick<HarnessRunRow, "outcomeCode">,
  arms: readonly Arm[],
): Arm[] {
  return isUntested(run) ? [] : [...arms];
}

export function untestedTitle(part: CandidateKind | null, newLessons: number): string {
  if (part === "prompt") return "Ratel could not test this prompt";
  return `Ratel could not test ${newLessons > 1 ? "these lessons" : "this lesson"}`;
}

/** Whether the project's own agent can run the test, or what is missing for it. */
export type OwnAgent =
  | { ok: true; evalId: string }
  | { ok: false; missing: "sandbox" | "prompt" | "eval"; why: string };

/** The next step of a person after a round that could not test. */
export function nextTest(agent: OwnAgent): { ready: boolean; text: string } {
  return agent.ok
    ? {
        ready: true,
        text: "Your own agent can run in a sandbox, with its real tools. Start a new run, and it tests each version there.",
      }
    : {
        ready: false,
        text: `Your own agent can test the text in a sandbox, with its real tools. That is not possible yet: ${agent.why}. You can also copy it and try it yourself.`,
      };
}
