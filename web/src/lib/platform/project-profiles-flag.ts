import type { FlagSubject } from "@/lib/contracts/feature-flags";
import { type FeatureFlagDeps, featureEnabled } from "@/lib/platform/experimental-features";

/**
 * `projectProfiles` (RTL-410): read each project for what it is. On, Agent health, Traces and
 * Session replay follow the project's profile (a chat, an agent host, a tool server, a search
 * gateway or a pipeline; words sent, turned off, or none by design): the copy, the setup nudges,
 * the run timeline and run list of agent hosts and tool servers, "Not measured" for signals that
 * need words, the run-level detectors (`detect-host.ts`) and the profile override in project
 * settings. Off, everything reads as before. The signal run stores the detected profile either way.
 *
 * A core switch (ADR-0004), off by default, read like every other (`featureEnabled`).
 */
export const PROJECT_PROFILES_FLAG = "projectProfiles" as const;

/** Whether project profiles are on for this subject (a project, at least). Never throws: a failed decision is off. */
export function projectProfilesOn(
  subject: FlagSubject,
  deps: Partial<FeatureFlagDeps> = {},
): Promise<boolean> {
  return featureEnabled(PROJECT_PROFILES_FLAG, subject, deps);
}
