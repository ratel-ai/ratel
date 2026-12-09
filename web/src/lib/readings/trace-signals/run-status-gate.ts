import type { FlagSubject } from "@/lib/contracts/feature-flags";
import { type FeatureFlagDeps, featureEnabled } from "@/lib/platform/experimental-features";

/**
 * Whether the shared failed-run rule (`runStatusOf`, RP-1797) decides failed runs: the core's
 * `unifiedRunStatus` switch, off by default. With it on, list_traces, get_run_stats, the Runs
 * page and Agent health count the same runs as failed, and a session fails on its last run. A failed decision is off.
 */
export const UNIFIED_RUN_STATUS_FLAG = "unifiedRunStatus" as const;

/** For the project and its organization; the most exact subject the caller knows. */
export function unifiedRunStatusEnabled(
  subject: FlagSubject,
  deps: Partial<FeatureFlagDeps> = {},
): Promise<boolean> {
  return featureEnabled(UNIFIED_RUN_STATUS_FLAG, subject, deps).catch(() => false);
}

/** The flag read the MCP operations take as a dependency: absent reads as off. */
export type UnifiedRunStatusRead = (
  projectId: string,
  organizationId: string | null,
) => Promise<boolean>;

/** The default read: the project and, when known, its organization. */
export const readUnifiedRunStatus: UnifiedRunStatusRead = (projectId, organizationId) =>
  unifiedRunStatusEnabled({ projectId, ...(organizationId ? { organizationId } : {}) });

/** Whether the switch is on for the caller's project, through an injected read. */
export function unifiedRunStatusFor(
  ctx: { projectId: string; organizationId: string | null },
  deps: { unifiedRunStatus?: UnifiedRunStatusRead },
): Promise<boolean> {
  return deps.unifiedRunStatus?.(ctx.projectId, ctx.organizationId) ?? Promise.resolve(false);
}
