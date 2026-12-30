import { MIN_PROMPT_CHARS } from "@/lib/ingest/prompt-match/match";
import { locate } from "./recorded-prompt";
import type { HarnessMethodId } from "./types";

/** Which one method a run trains, and the prompt that it improves (ADR-0039). Pure. */

/** The part of the usable cases that must have the same prompt, so that a run can rewrite it. */
export const SHARED_PROMPT_SHARE = 0.8;

export type MethodChoice = {
  method: HarnessMethodId;
  /** Set when the prompt comes from the traces: the Catalog has none. */
  baseText?: string;
  /** Which method runs and why, for a person. */
  why: string;
};

/**
 * GEPA when there is a prompt to rewrite, ACE when there is none: a run pays for one method.
 * `systems` has the recorded system prompt of each usable case, null for a case with none. A null
 * list: the evaluator does not read recordings, because the project's own agent runs the cases.
 */
export function chooseMethod(
  promptName: string | null,
  systems: ReadonlyArray<string | null> | null,
): MethodChoice {
  if (systems && !systems.some((system) => system?.trim())) {
    return {
      method: "ace",
      why: "ACE ran and built a playbook, because the traces have no system prompt that a new prompt could replace.",
    };
  }
  if (promptName !== null) {
    return {
      method: "gepa",
      why: `GEPA ran and rewrote the prompt, because the Catalog has the prompt ${promptName}.`,
    };
  }
  const shared = sharedPrompt(systems ?? []);
  if (shared) {
    return {
      method: "gepa",
      baseText: shared.text,
      why: `GEPA ran and rewrote the prompt, because ${shared.cases} of ${systems?.length} cases have the same system prompt in their traces.`,
    };
  }
  return {
    method: "ace",
    why: `ACE ran and built a playbook, because the Catalog has no prompt for this run and no system prompt is the same in ${SHARED_PROMPT_SHARE * 100}% of the cases.`,
  };
}

/**
 * The longest recorded prompt that enough cases have, alone or with text around it. It looks for the
 * text as `withCandidate` does. The match of ingest reads each run of spaces as one, so it accepts
 * prompts that `withCandidate` cannot find: there the candidate takes the whole place, and the
 * values that the agent put around the prompt are lost.
 */
function sharedPrompt(
  systems: ReadonlyArray<string | null>,
): { text: string; cases: number } | null {
  const counts = new Map<string, number>();
  for (const system of systems) {
    const text = system?.trim();
    if (text) counts.set(text, (counts.get(text) ?? 0) + 1);
  }
  const longestFirst = [...counts.keys()]
    .filter((text) => text.length >= MIN_PROMPT_CHARS)
    .sort((a, b) => b.length - a.length);
  for (const text of longestFirst) {
    let cases = 0;
    for (const [other, count] of counts) if (locate(other, text)) cases += count;
    if (cases >= systems.length * SHARED_PROMPT_SHARE) return { text, cases };
  }
  return null;
}
