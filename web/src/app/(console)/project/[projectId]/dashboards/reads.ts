import { cache } from "react";
import { isRestrictedBySupportSession } from "@/lib/platform/support-session";
import { listDashboards } from "@/lib/views/dashboards/store";
import { ensureDefaultDashboards } from "@/lib/views/dashboards/templates/store";
import { dashboardsScope } from "./context";

/**
 * The Dashboards list's read, once per request (React `cache`): the page reads in its header's
 * actions and in its body, and each asks here for the same rows.
 */

/** The project's dashboards, or null without a database. */
export const readDashboards = cache(async (projectId: string) => {
  const scope = await dashboardsScope(projectId);
  if (!scope) return null;
  const restricted = await isRestrictedBySupportSession();
  // A project gets Tools, Cost and Reliability one time, where its list is read. A support session
  // may look but not change, so it makes none.
  if (!restricted) await ensureDefaultDashboards(scope.project.id);
  return { scope, restricted, dashboards: await listDashboards(scope.project.id) };
});
