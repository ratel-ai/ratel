import { Badge } from "@ratel/design-system/badge";
import type { RunPageModel } from "@/lib/views/evals/run-page";

/**
 * The words of a run's header, which the page draws in small Suspense boundaries of their own
 * while `RunView` draws the body.
 */

/** The minute a run started, as its header says it. */
function startedAt(model: RunPageModel): string {
  return model.at.slice(0, 16).replace("T", " ");
}

/** The run's name, else the minute it started. */
export function runTitle(model: RunPageModel): string {
  return model.name ?? `Run of ${startedAt(model)}`;
}

/** The sandbox (or that it ran on an MCP server) and the commit it ran on, and when. */
export function runDescription(model: RunPageModel): string {
  return `${model.sandboxName ?? "MCP server"}${model.commit ? ` at ${model.commit}` : ""} · ${startedAt(model)} UTC`;
}

/** Whether the run is still running. */
export function RunState({ model }: { model: RunPageModel }) {
  return model.state === "running" ? (
    <Badge tone="info">Running</Badge>
  ) : (
    <Badge tone="neutral">Completed</Badge>
  );
}
