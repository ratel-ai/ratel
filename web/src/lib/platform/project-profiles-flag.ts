import type { FlagSubject } from "@/lib/contracts/feature-flags";
import { type FeatureFlagDeps, featureEnabled } from "@/lib/platform/experimental-features";

/**
 * `projectProfiles` (ADR-0017, RTL-410): the project kind. On, Agent health, Traces, Session
 * replay and MCP read a project by its detected (or set) profile, Settings > General shows the
 * Project kind, MCP has `get_project_profile` and `set_project_profile`, and the run-level issues
 * (`detect-host.ts`) are raised. Off, every project reads as a chat, as before.
 *
 * A core switch (ADR-0004), off by default. The signal run still detects and stores the profile
 * either way: it is data only, and a project that turns the flag on reads its kind at once.
 */
export const PROJECT_PROFILES_FLAG = "projectProfiles" as const;

/** Whether project profiles are on for this subject. Never throws: a failed decision is off. */
export function projectProfilesOn(
  subject: FlagSubject,
  deps: Partial<FeatureFlagDeps> = {},
): Promise<boolean> {
  return featureEnabled(PROJECT_PROFILES_FLAG, subject, deps);
}
