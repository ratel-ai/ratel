import { findProjectScope } from "@/lib/console/scope/project-scope";
import { projectProfileFor } from "@/lib/readings/trace-signals/profile-store";
import type { ResolvedProfile } from "@/lib/readings/trace-signals/project-profile";

/**
 * The profile a Traces page reads its project by (RTL-410), for the reader's
 * organization: null with the `projectProfiles` flag off, and on any failure,
 * so the page renders as before. Server only.
 */
export async function traceProfileFor(projectId: string): Promise<ResolvedProfile | null> {
  const scope = await findProjectScope(projectId).catch(() => null);
  return projectProfileFor(projectId, scope?.organization.id ?? null);
}
