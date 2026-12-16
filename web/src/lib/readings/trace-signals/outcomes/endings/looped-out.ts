import type { StepDraft } from "@/lib/ledger/types";
import {
  DEFAULT_PROBLEM_THRESHOLDS,
  type ProblemThresholds,
} from "@/lib/readings/trace-problems/thresholds";
import type { EndingReader } from "@/lib/readings/trace-signals/outcomes/endings/types";
import type { FusionCause } from "@/lib/readings/trace-signals/outcomes/kinds";
import type { RunModelCall } from "@/lib/readings/trace-signals/signals/cut-off";
import { endedInLoop, type LoopEnd } from "@/lib/readings/trace-signals/signals/loops";

/**
 * The streak a turn's tool calls ended inside, read from its ledger steps by
 * the rule Agent health's `repeated_call` and `call_circle` use
 * (`signals/loops.ts`). Null when the calls end outside one.
 */
export function loopOfSteps(
  steps: readonly StepDraft[],
  t: ProblemThresholds = DEFAULT_PROBLEM_THRESHOLDS,
): LoopEnd | null {
  const calls = steps.flatMap((step) =>
    step.kind === "invoke" && step.targetId !== null
      ? [
          {
            toolId: step.targetId,
            at: step.occurredAt.getTime(),
            outcome: step.outcome,
            tookMs: step.tookMs,
          },
        ]
      : [],
  );
  return endedInLoop(calls, t);
}

/** Finish reasons that say the model asked for a tool, not that it answered (lower case). */
const TOOL_FINISH_REASONS: ReadonlySet<string> = new Set([
  "tool_calls",
  "tool-calls",
  "tool_use",
  "function_call",
]);

/**
 * Whether the run's model answered after its last tool call: its last model
 * call came later, did not fail, and gave an answer (a finish reason other
 * than a tool request, or, with no finish reason, output tokens).
 */
function answeredAfter(calls: readonly RunModelCall[], lastToolAt: number): boolean {
  const last = [...calls].sort((a, b) => a.at - b.at).at(-1);
  if (last === undefined || last.at <= lastToolAt || last.failed) return false;
  const reason = last.finishReason?.trim().toLowerCase() ?? "";
  return reason.length > 0 ? !TOOL_FINISH_REASONS.has(reason) : (last.outputTokens ?? 0) > 0;
}

/**
 * `looped_out`: the run ended inside a streak of the same call repeated, or of
 * calls going in a circle, with no new call working after the streak began: a
 * step cap ended it. Where the run's model calls are known, a model answer
 * after the last tool call clears it (the agent stopped looping and answered),
 * and a run with an error is a failure the rules already read.
 */
export const loopedOut: EndingReader = {
  cause: "looped_out",
  read: async (turns, context) => {
    const out = new Map<string, FusionCause>();
    for (const turn of turns) {
      if (!turn.loop) continue;
      const run = turn.runId === null ? undefined : context.runs.get(turn.runId);
      if (run && (run.failed || answeredAfter(run.calls, turn.loop.lastAt))) continue;
      out.set(turn.turnId, "looped_out");
    }
    return out;
  },
};
