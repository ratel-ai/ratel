import type { ProblemKind } from "@/lib/readings/trace-problems/types";
import type { FusionCause } from "@/lib/readings/trace-signals/outcomes/kinds";

/**
 * The issue each silent cause shares its rule with, the most telling kind
 * first (the table in `readings/trace-signals/README.md`). The cause and the
 * issue read the same rule, so a task that ended on one has the other where it
 * is listed. Null has no issue: `claimed_without_action` is a hallucination
 * and has its own page, `abandoned` is a person who went away, and
 * `could_not_do` fails no task (its requests are missing abilities).
 */
export const CAUSE_ISSUES: Readonly<Record<FusionCause, readonly ProblemKind[] | null>> = {
  time_limit_cut: ["time_limit_cut"],
  looped_out: ["call_circle", "repeated_call"],
  tool_pending: ["tool_pending"],
  hidden_error: ["hidden_error"],
  no_answer: ["run_no_answer"],
  answer_cut: ["answer_truncated"],
  empty_answer: ["empty_answer"],
  could_not_do: null,
  claimed_without_action: null,
  abandoned: null,
};
