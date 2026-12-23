import type { StepDraft } from "@/lib/ledger/types";
import { toolName } from "@/lib/readings/trace-signals/hallucinations/action-class";
import type {
  ContentCall,
  TurnContent,
} from "@/lib/readings/trace-signals/hallucinations/content-rules";
import { stepCalls } from "@/lib/readings/trace-signals/step-calls";

/**
 * The index of the content call a step is: the same tool, counted in order;
 * null when the content has none. Where the conversation also carries the
 * calls of earlier turns, it holds more calls of the tool than the turn made:
 * the turn's own are the last ones.
 */
export function callOfStep(
  steps: readonly StepDraft[],
  content: TurnContent,
  ordinal: number,
): number | null {
  const calls = stepCalls(steps);
  const at = calls.findIndex(({ step }) => step.ordinal === ordinal);
  if (at < 0) return null;
  const name = toolName(calls[at]!.node);
  const own = calls.filter(({ node }) => toolName(node) === name).length;
  const nth = calls.slice(0, at + 1).filter(({ node }) => toolName(node) === name).length;
  const said = content.calls.flatMap((call: ContentCall, index) =>
    toolName(call.name) === name ? [index] : [],
  );
  return said[Math.max(0, said.length - own) + nth - 1] ?? null;
}
