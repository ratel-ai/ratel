import { revalidatePath } from "next/cache";

/** Next's `revalidatePath`, or a test's recorder. */
export type RevalidateRoute = (path: string, type: "layout" | "page") => void;

/**
 * Invalidates every console page, for a change that shows across a project's pages (a project
 * setting, a price, a workspace connection). With a type, `revalidatePath` takes the route file's
 * path, route groups included, and Next tags each page with the layout of every folder above it:
 * `/(console)/layout` reaches each project page, whatever route group holds it. These changes are
 * rare, so clearing all console pages costs little.
 */
export function revalidateProjectPages(revalidate: RevalidateRoute = revalidatePath): void {
  revalidate("/(console)", "layout");
}
