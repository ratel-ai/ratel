import { formatPercent } from "@/lib/synthesis/traces/v2/format";
import { changedCases } from "./changed-cases";
import type { LearnedResult } from "./improved";
import { type RunListRow, runState, type StateTone } from "./page-model";
import { PART_TITLES, PARTS } from "./parts";
import { harnessPartHref } from "./paths";
import { partOfRun } from "./run-part";
import type { HarnessRunRow } from "./schema";
import { separation } from "./separation";
import type { CandidateKind } from "./types";
import { isUntested } from "./untested";

/** The two choices at the top of the Harness page, and which one is open first. Pure. */

export type PartChoice = {
  part: CandidateKind;
  title: string;
  href: string;
  /** As "45% → 95%". Null: there is no score to show. */
  score: { before: string; after: string } | null;
  state: { label: string; tone: StateTone };
  /** The run that the part opens with. Null: no run trained it. */
  runId: string | null;
};

type Result = Pick<LearnedResult, "candidate"> & {
  run: Pick<LearnedResult["run"], "id" | "promptId" | "outcomeCode">;
  arms: readonly Pick<LearnedResult["arms"][number], "arm" | "passRate" | "caseResults">[];
  ship: Pick<LearnedResult["ship"], "state" | "shipment" | "history" | "changed">;
};

/**
 * The proven results that wait for a person, by part, the newest first. For each prompt, and for the
 * playbook, only the newest one counts: with a newer one that went live, an older one is history. A
 * gain that the test does not prove waits for nobody.
 */
export function waitingRuns(newestFirst: readonly Result[]): Map<CandidateKind, string> {
  const waiting = new Map<CandidateKind, string>();
  const settled = new Set<string>();
  for (const { run, candidate, arms, ship } of newestFirst) {
    const subject = candidate.kind === "playbook" ? "playbook" : `prompt:${run.promptId}`;
    if (settled.has(subject)) continue;
    if (ship.shipment || ship.history.length > 0) {
      settled.add(subject);
      continue;
    }
    // A person copies a prompt that is not in the Catalog: Ratel cannot publish it.
    const toCopy = candidate.kind === "prompt" && run.promptId === null && !ship.changed;
    if (ship.state !== "ready" && !toCopy) continue;
    if (run.outcomeCode === "unreliable" || verdictOf(arms, candidate.kind) !== "better") continue;
    settled.add(subject);
    if (!waiting.has(candidate.kind)) waiting.set(candidate.kind, run.id);
  }
  return waiting;
}

/** The run that a part opens with: the one that waits for a person, else the newest one. */
export function runsOfPart(
  part: CandidateKind,
  runs: readonly RunListRow[],
  waiting: string | null,
): { runId: string | null; earlier: RunListRow[] } {
  const own = runs.filter((run) => run.part === part);
  const runId = waiting ?? own[0]?.id ?? null;
  return { runId, earlier: own.filter(({ id }) => id !== runId) };
}

export function partChoices(input: {
  projectId: string;
  /** The newest first. */
  runs: readonly HarnessRunRow[];
  rows: readonly RunListRow[];
  results: readonly Result[];
  waiting: ReadonlyMap<CandidateKind, string>;
  /** Why no run can rewrite the prompt. */
  blocked: string | null;
}): PartChoice[] {
  return PARTS.map((part) => {
    const { runId } = runsOfPart(part, input.rows, input.waiting.get(part) ?? null);
    const run = input.runs.find(({ id }) => id === runId);
    const result = input.results.find((one) => one.run.id === runId);
    return {
      part,
      title: PART_TITLES[part],
      href: harnessPartHref(input.projectId, part),
      runId,
      ...(run
        ? choiceOf(run, result)
        : {
            score: null,
            state: {
              label:
                part === "prompt" && input.blocked ? "Ratel cannot train it now" : "No run yet",
              tone: "neutral" as const,
            },
          }),
    };
  });
}

/** What waits for a person comes first, then a run that goes on, then the newest run. */
export function openPart(input: {
  runs: readonly HarnessRunRow[];
  waiting: ReadonlyMap<CandidateKind, string>;
  blocked: string | null;
}): CandidateKind {
  const [waits] = input.waiting.keys();
  const open = input.runs.find((run) => runState(run).open);
  const trained = open ?? input.runs.find((run) => partOfRun(run) !== null);
  return waits ?? (trained && partOfRun(trained)) ?? (input.blocked ? "playbook" : "prompt");
}

function choiceOf(
  run: HarnessRunRow,
  result: Result | undefined,
): Pick<PartChoice, "score" | "state"> {
  const { label, tone } = runState(run);
  const verdict = result && verdictOf(result.arms, result.candidate.kind);
  // A person can put a text live that Ratel could not test.
  if (result && isUntested(run) && result.ship.history.length > 0) {
    return { score: null, state: resultState(result.ship, "better") };
  }
  if (!result || !verdict || run.outcomeCode === "unreliable") {
    return { score: null, state: { label, tone } };
  }
  const rateOf = (kind: string) =>
    formatPercent(result.arms.find(({ arm }) => arm === kind)?.passRate ?? null);
  const score = { before: rateOf("baseline"), after: rateOf(result.candidate.kind) };
  return { score, state: resultState(result.ship, verdict) };
}

function resultState(
  ship: Result["ship"],
  verdict: "better" | "worse" | "close",
): PartChoice["state"] {
  const isWorse = ship.history.some((live) => !live.endedAt && live.verdict === "worse");
  if (isWorse) return { label: "Live, and worse", tone: "danger" };
  if (ship.state === "live") return { label: "Live", tone: "success" };
  if (verdict === "worse") return { label: "Worse than before", tone: "danger" };
  if (verdict === "close") return { label: "No clear gain", tone: "neutral" };
  if (ship.changed) return { label: "Out of date", tone: "warning" };
  if (ship.history.length > 0) return { label: "Not live now", tone: "neutral" };
  return { label: "Ready to copy", tone: "success" };
}

export function verdictOf(arms: Result["arms"], kind: CandidateKind) {
  const changed = changedCases(arms, kind);
  return changed && separation(changed.better.length, changed.worse.length);
}

/** Why no run can rewrite the prompt now, from the newest run that looked for it. Null: one can, or none looked. */
export function promptBlocked(
  hasCatalogPrompt: boolean,
  runs: readonly Pick<
    HarnessRunRow,
    "promptId" | "evaluator" | "outcomeCode" | "baseText" | "promptRecorded"
  >[],
): string | null {
  if (hasCatalogPrompt) return null;
  const looked = runs.find(
    ({ promptId, evaluator, outcomeCode }) =>
      promptId === null && (evaluator !== null || REFUSED.includes(outcomeCode ?? "")),
  );
  if (!looked || (looked.baseText && !REFUSED.includes(looked.outcomeCode ?? ""))) return null;
  const isMissing =
    looked.outcomeCode === "no_recorded_prompt" ||
    (looked.outcomeCode !== "no_shared_prompt" && looked.promptRecorded === false);
  const why = isMissing
    ? "your traces do not show the prompt"
    : "your traces have different prompts";
  return `The prompt is not in the Catalog, and ${why}. You can train the playbook: its lessons go after the prompt that your agent has. Or add the prompt to the Catalog.`;
}
const REFUSED = ["no_recorded_prompt", "no_shared_prompt"];
