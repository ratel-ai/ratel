import { revalidatePath } from "next/cache";

/**
 * The route folders that hold a project's pages, one per route group. `revalidatePath` with a
 * type takes the route file's path, route groups included: `/project/<id>` with `"layout"` matches
 * no page. A new route group that holds project pages goes in this list.
 */
export const PROJECT_ROUTE_ROOTS = [
  "/(console)/project/[projectId]",
  "/(console)/(evals-gate)/project/[projectId]",
  "/(console)/(repositories-gate)/project/[projectId]",
  "/(console)/(sandbox-gate)/project/[projectId]",
  "/(console)/(session-replay)/project/[projectId]",
  "/(console)/(stage-spine)/project/[projectId]",
] as const;

/**
 * Invalidates every page of every project, for a change that shows across a project's pages (a
 * project setting, a price, a workspace connection). A route pattern cannot name one project.
 */
export function revalidateProjectPages(): void {
  for (const root of PROJECT_ROUTE_ROOTS) revalidatePath(root, "layout");
}
