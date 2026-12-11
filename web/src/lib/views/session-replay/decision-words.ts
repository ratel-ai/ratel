import type { DecisionNote, DecisionTiming } from "@/lib/ingest/decisions/decision";
import type { DecisionPlace } from "./timeline";

/** What a decision's numbers and position rest on, in words, for the inspector and for MCP. */

export const DECISION_NOTE_TEXT: Record<DecisionNote, string> = {
  kept_worked_out: "The trace has no kept count. Kept is what came in less what was removed.",
  removed_worked_out: "The trace has no removed count. Removed is what came in less what was kept.",
  unsure_counted_apart:
    "The trace counts the unsure items apart from the kept ones. Kept includes them here.",
  also_ended_badly: "The trace also reports a run that was skipped, timed out or failed.",
  counts_disagree: "These counts do not add up. They are shown as the trace sent them.",
};

/** How its position in the turn was chosen; null when its own start says it all. */
export function decisionWhen(timing: DecisionTiming, placed: DecisionPlace): string | null {
  if (timing.reported)
    return timing.insideTool === null
      ? null
      : `It ran inside the call to ${timing.insideTool}, so that call's time includes it.`;
  return `The trace does not say when it ran. ${placeText(placed)}`;
}

function placeText(placed: DecisionPlace): string {
  switch (placed.by) {
    case "tool":
      return placed.calls === 1
        ? `It is after the call to ${placed.tool} because the project's mapping says so.`
        : `The mapping puts it after ${placed.tool}, which this turn called ${placed.calls} times. It is after the last call.`;
    case "turn_end":
      return placed.tool === null
        ? "It is at the end of the turn because nothing gives its position."
        : `The mapping puts it after ${placed.tool}, which this turn did not call. It is at the end of the turn.`;
    case "step":
    case "time":
      return "It is after the step that reported it.";
  }
}
