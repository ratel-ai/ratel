import { MIN_PROMPT_CHARS } from "@/lib/ingest/prompt-match/match";
import { withoutPlaybook } from "./playbook";
import { locate } from "./recorded-prompt";
import type { CandidateKind, HarnessMethodId } from "./types";

/** The part that a person chose for a run: its method, and the prompt that is in both arms (ADR-0039). Pure. */

/** The part of the usable cases that must have the same prompt, so that a run can rewrite it. */
export const SHARED_PROMPT_SHARE = 0.8;

const METHODS: Record<CandidateKind, HarnessMethodId> = { prompt: "gepa", playbook: "ace" };

export function methodOf(part: CandidateKind): HarnessMethodId {
  return METHODS[part];
}

/**
 * The part that a run trains. A run from before a person chose has none, so its method says it. Null:
 * such a run that did not read its cases.
 */
export function partOfRun(run: {
  part: CandidateKind | null;
  methods: readonly HarnessMethodId[];
}): CandidateKind | null {
  if (run.part) return run.part;
  const [method] = run.methods;
  return method ? (method === "ace" ? "playbook" : "prompt") : null;
}

/** Ends a refused prompt run: the other part is open to this project. */
const PLAYBOOK_INSTEAD =
  "Improve the playbook instead: its lessons go after the prompt that your agent has.";

export type PromptRefusal = "no_recorded_prompt" | "no_shared_prompt";
export type PromptBase =
  | {
      ok: true;
      /** Set when the prompt comes from the traces: the Catalog has none. */
      baseText?: string;
      /** Where the prompt comes from, for a person. Null: the Catalog has it, or nothing is known. */
      note: string | null;
    }
  | { ok: false; code: PromptRefusal; message: string };

/**
 * The prompt that a run works on, or why a prompt run has none to rewrite. A playbook run is never
 * refused here: it needs no prompt. `promptName` null: no text of the prompt is known. `systems` has the recorded system prompt of each usable case,
 * null for a case with none. A null list: the evaluator does not read recordings, because the
 * project's own agent runs the cases.
 */
export function promptBase(
  part: CandidateKind,
  promptName: string | null,
  systems: ReadonlyArray<string | null> | null,
): PromptBase {
  const prompts = (systems ?? []).map((system) => system && withoutPlaybook(system));
  if (part === "prompt" && systems && !prompts.some((text) => text?.trim())) {
    return {
      ok: false,
      code: "no_recorded_prompt",
      message: `The traces have no system prompt that a new prompt could replace. ${PLAYBOOK_INSTEAD}`,
    };
  }
  if (promptName !== null) return { ok: true, note: null };
  const shared = sharedPrompt(prompts);
  if (shared) {
    return {
      ok: true,
      baseText: shared.text,
      note: `The prompt comes from the traces: ${shared.cases} of ${prompts.length} cases have the same one.`,
    };
  }
  if (part === "playbook") return { ok: true, note: null };
  return {
    ok: false,
    code: "no_shared_prompt",
    message: `Ratel has no prompt to rewrite: the run names no Catalog prompt, and no system prompt is the same in ${SHARED_PROMPT_SHARE * 100}% of the cases. ${PLAYBOOK_INSTEAD}`,
  };
}

/**
 * The longest recorded prompt that enough cases have, alone or with text around it. It looks for the
 * text as `systemOf` does. The match of ingest reads each run of spaces as one, so it accepts
 * prompts that `systemOf` cannot find: there the candidate takes the whole place, and the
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
