import type { FlagSubject } from "@/lib/contracts/feature-flags";
import { type FeatureFlagDeps, featureEnabled } from "@/lib/platform/experimental-features";
import type { UnifiedRunStatusRead } from "./run-status-gate";

/**
 * Whether a run whose parent span was not received reads its end from the agent's own span and its
 * duration from all its spans (`synthesis/traces/top-span.ts`): the core's `missingParentRuns`
 * switch, off by default. Owner: marcelloghiozzi. Remove this file and the flag once it is on for
 * every organization. A failed decision is off.
 */
export const MISSING_PARENT_RUNS_FLAG = "missingParentRuns" as const;

/** For the project and its organization; the most exact subject the caller knows. */
export function missingParentRunsEnabled(
  subject: FlagSubject,
  deps: Partial<FeatureFlagDeps> = {},
): Promise<boolean> {
  return featureEnabled(MISSING_PARENT_RUNS_FLAG, subject, deps).catch(() => false);
}

/** The flag read that routes and MCP operations take as a dependency: absent reads as off. */
export type MissingParentRunsRead = UnifiedRunStatusRead;

/** The default read: the project and, when known, its organization. */
export const readMissingParentRuns: MissingParentRunsRead = (projectId, organizationId) =>
  missingParentRunsEnabled({ projectId, ...(organizationId ? { organizationId } : {}) });

/** Whether the switch is on for the caller's project, through an injected read. */
export function missingParentRunsFor(
  ctx: { projectId: string; organizationId: string | null },
  deps: { missingParentRuns?: MissingParentRunsRead },
): Promise<boolean> {
  return deps.missingParentRuns?.(ctx.projectId, ctx.organizationId) ?? Promise.resolve(false);
}
