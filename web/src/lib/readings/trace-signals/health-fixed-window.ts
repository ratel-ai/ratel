import type { FlagSubject } from "@/lib/contracts/feature-flags";
import { type FeatureFlagDeps, featureEnabled } from "@/lib/platform/experimental-features";

/**
 * `healthFixedWindow` (RP-1800): Agent health figures read the window they show. On, the page and
 * `get_agent_health` recompute the open issues over the shown window (not the signal run's 30 to
 * 90 days), a slow task is compared with the other tasks only, and the Calls work rate counts the
 * failed calls as the span tools do. Off, everything reads as before.
 *
 * A core switch (ADR-0004), off by default.
 */
export const HEALTH_FIXED_WINDOW_FLAG = "healthFixedWindow" as const;

/** Whether health figures read the shown window for this subject. Never throws: a failed decision is off. */
export function healthFixedWindowOn(
  subject: FlagSubject,
  deps: Partial<FeatureFlagDeps> = {},
): Promise<boolean> {
  return featureEnabled(HEALTH_FIXED_WINDOW_FLAG, subject, deps);
}
