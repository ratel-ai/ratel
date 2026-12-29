import type { StepDraft } from "@/lib/ledger/types";
import {
  DEFAULT_PROBLEM_THRESHOLDS,
  type ProblemThresholds,
} from "@/lib/readings/trace-problems/thresholds";
import { actionClassOf } from "@/lib/readings/trace-signals/hallucinations/action-class";
import {
  CANT_TELL,
  type EndingFound,
  type EndingReader,
} from "@/lib/readings/trace-signals/outcomes/endings/types";
import {
  answeredAtEnd,
  askedForTool,
  type RunModelCall,
} from "@/lib/readings/trace-signals/signals/cut-off";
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

/**
 * Whether the run's model calls show that no answer came after its last tool
 * call: its last model call ended before it, failed, asked for another tool, or
 * gave no output, and no call beside it shows an answer (`answeredAtEnd`). A
 * last call that reports neither a finish reason nor an output count shows
 * nothing, so it is not proof. A last call the caller stopped is `no_answer`.
 */
function endedUnanswered(calls: readonly RunModelCall[], lastToolAt: number): boolean {
  const last = [...calls].sort((a, b) => a.at - b.at).at(-1);
  if (last === undefined || answeredAtEnd(calls, lastToolAt)) return false;
  if (last.at + (last.tookMs ?? 0) <= lastToolAt || last.failed) return true;
  const reason = last.finishReason?.trim() ?? "";
  return reason.length > 0 ? askedForTool(last) : last.outputTokens === 0;
}

/** Lookups whose verb the action classes do not know: `grep_repo`, `glob`, `web_browse`. */
const LOOKUP = /(?:^|[^a-z])(?:grep|glob|scan|browse|inspect|explore|tail|ls|cat)(?:[^a-z]|$)/i;

const looksUp = (tool: string): boolean => {
  const actionClass = actionClassOf(tool);
  return actionClass === "read" || (actionClass === null && LOOKUP.test(tool));
};

/**
 * Whether the loop's last call may be the agent's last word: the run closed on
 * it, and some tool of the loop does more than look things up. An agent can
 * speak through a tool (`post_message`), and such a run ends well on one.
 */
function mayEndOnTool(calls: readonly RunModelCall[], loop: LoopEnd): boolean {
  const lastModelAt = Math.max(...calls.map(({ at }) => at));
  return lastModelAt <= loop.lastAt && !loop.toolIds.every(looksUp);
}

/**
 * `looped_out`: the run ended inside a streak of the same call repeated, or of
 * calls going in a circle, with no new call working after the streak began: a
 * step cap ended it. Read only where the run's own model calls show that no
 * answer followed. A turn with no OpenTelemetry run, or a run with no model
 * call, may have answered, so its loop is left to Agent health's issues and
 * never fails the task. A run that closed on a tool that does more than look
 * things up is `CANT_TELL` (`mayEndOnTool`). A run with an error is a failure the rules already read.
 */
export const loopedOut: EndingReader = {
  cause: "looped_out",
  readable: (context) => [...context.runs.values()].some((run) => run.calls.length > 0),
  read: async (turns, context) => {
    const out = new Map<string, EndingFound>();
    for (const turn of turns) {
      if (!turn.loop || turn.runId === null) continue;
      const run = context.runs.get(turn.runId);
      if (!run || run.failed || !endedUnanswered(run.calls, turn.loop.lastAt)) continue;
      out.set(turn.turnId, mayEndOnTool(run.calls, turn.loop) ? CANT_TELL : "looped_out");
    }
    return out;
  },
};
