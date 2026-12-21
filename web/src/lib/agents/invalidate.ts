import { revalidatePath } from "next/cache";
import { agentHref } from "@/lib/agents/paths";
import { projectRoot } from "@/lib/console/navigation";

/** Next's `revalidatePath`, or a test's recorder. */
export type Revalidate = (path: string, type?: "layout" | "page") => void;

/** Invalidates the pages that show a project's agent data, after a write. */
export type InvalidateAgentViews = (projectId: string) => void;

/**
 * The pages that show a project's agent data: the Agent tab with its sections (threads, memory,
 * routines, usage), and the Overview, whose agent panel shows the member's cards and recent work.
 */
export function agentViewPaths(projectId: string): { path: string; type: "layout" | "page" }[] {
  return [
    { path: agentHref(projectId), type: "layout" },
    { path: projectRoot(projectId), type: "page" },
  ];
}

/**
 * Invalidates the agent's pages. From a Server Action this also clears the browser's client
 * cache, so Back never shows a page from before the write. Outside a request (a job that runs
 * the agent's tools) Next refuses the call and there is no cache to clear: it does nothing then.
 */
export function invalidateAgentViews(
  projectId: string,
  revalidate: Revalidate = revalidatePath,
): void {
  try {
    for (const { path, type } of agentViewPaths(projectId)) revalidate(path, type);
  } catch (error) {
    if (outsideARequest(error)) return;
    throw error;
  }
}

/** Next's refusal when nothing tracks a request: a job, a script. */
function outsideARequest(error: unknown): boolean {
  return error instanceof Error && error.message.includes("static generation store missing");
}
