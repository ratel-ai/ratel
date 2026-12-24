import { MAX_EVAL_NAME_CHARS } from "@/lib/views/evals/domain/eval";
import type { PredefinedKey } from "@/lib/views/evals/domain/predefined-scorers";
import {
  checkEvalDraft,
  type FormContext,
  libraryKey,
  type NewEvalBody,
} from "@/lib/views/evals/eval-form";

/** How many recent traces the first eval runs on, unless the person types another number. */
export const FIRST_EVAL_TRACES = 20;

/** The first eval runs on traces, and a row from a trace has no expected answer to compare with. */
const NEEDS_EXPECTED: PredefinedKey = "output_equals_expected";

export type FirstEvalSetup =
  | { kind: "no_sandbox" }
  | { kind: "no_scorer" }
  | { kind: "ready"; sandboxes: string[]; scorers: Array<{ key: string; name: string }> };

/**
 * What the evals step can offer (the "New eval" dialog's rules, cut to one choice each): an eval
 * needs a sandbox with a ready version and a scorer a trial can run with no settings to fill.
 */
export function firstEvalSetup(ctx: FormContext): FirstEvalSetup {
  if (ctx.sandboxes.length === 0) return { kind: "no_sandbox" };
  const runnable = ctx.library.filter(
    (entry) =>
      entry.source !== "eval" &&
      entry.usable &&
      entry.settings.length === 0 &&
      !(entry.source === "predefined" && entry.id === NEEDS_EXPECTED),
  );
  const scorers = [
    ...runnable.filter(({ source }) => source === "project"),
    ...runnable.filter(({ source }) => source !== "project"),
  ].map((entry) => ({ key: libraryKey(entry), name: entry.name }));
  if (scorers.length === 0) return { kind: "no_scorer" };
  return { kind: "ready", sandboxes: ctx.sandboxes.map(({ name }) => name), scorers };
}

export type FirstEvalChoice = { sandbox: string; scorer: string; traces: string };

/**
 * The request of the first eval: the sandbox's newest ready version on the last traces, one
 * trial, the scorer deciding. Checked by the console's own rules; a refusal is one line.
 */
export function firstEvalBody(
  ctx: FormContext,
  choice: FirstEvalChoice,
): { ok: true; body: NewEvalBody } | { ok: false; message: string } {
  const checked = checkEvalDraft(
    {
      name: `First eval of ${choice.sandbox}`.slice(0, MAX_EVAL_NAME_CHARS),
      taskId: "",
      runtime: { kind: "sandbox", sandboxName: choice.sandbox, version: "latest" },
      dataset: { kind: "last_traces", limit: choice.traces.trim() },
      params: {},
      matrixOn: false,
      matrix: {},
      scorers: [{ key: choice.scorer, gating: true, settings: {} }],
      trials: "1",
    },
    ctx,
  );
  if (checked.ok) return checked;
  return { ok: false, message: Object.values(checked.errors)[0] ?? "Check the fields." };
}
