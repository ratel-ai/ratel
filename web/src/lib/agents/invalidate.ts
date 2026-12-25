import { revalidatePath } from "next/cache";
import { agentHref } from "@/lib/agents/paths";
import { projectRoot } from "@/lib/console/navigation";
import { getLogger } from "@/lib/platform/logger";

/** Next's `revalidatePath` on a literal pathname, or a test's recorder. */
export type Revalidate = (path: string) => void;

/** Invalidates the pages that show a project's agent data, after a write. */
export type InvalidateAgentViews = (projectId: string) => void;

/** What to do with a revalidation that failed after the write committed. */
export type OnInvalidateError = (error: unknown, projectId: string) => void;

const logger = getLogger("agents/invalidate");

/**
 * The pages that show a project's agent data: the Agent tab (threads are `?thread=` on it), each
 * of its sections, and the Overview, whose agent panel shows the member's cards and recent work.
 * Literal pathnames: Next tags each page with its pathname, while a path with a type must name the
 * route file, route groups included (`/(console)/project/[projectId]/agent`).
 */
export function agentViewPaths(projectId: string): string[] {
  const agent = agentHref(projectId);
  return [agent, `${agent}/memory`, `${agent}/routines`, `${agent}/usage`, projectRoot(projectId)];
}

/**
 * Invalidates the agent's pages. From a Server Action this also clears the browser's client
 * cache, so Back never shows a page from before the write. Outside a request (a job that runs
 * the agent's tools) Next refuses the call and there is no cache to clear: it does nothing then.
 * It never throws: the write has committed, and a failed write reported to an agent would be
 * retried and duplicated. Any other failure is logged.
 */
export function invalidateAgentViews(
  projectId: string,
  revalidate: Revalidate = revalidatePath,
  onError: OnInvalidateError = logFailure,
): void {
  try {
    for (const path of agentViewPaths(projectId)) revalidate(path);
  } catch (error) {
    if (outsideARequest(error)) return;
    onError(error, projectId);
  }
}

function logFailure(error: unknown, projectId: string): void {
  logger.error({ err: error, project_id: projectId }, "agent_views_invalidate_failed");
}

/** Next's refusal when nothing tracks a request: a job, a script. */
function outsideARequest(error: unknown): boolean {
  return error instanceof Error && error.message.includes("static generation store missing");
}
