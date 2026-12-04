import type { FlagSubject } from "@/lib/contracts/feature-flags";
import { type FeatureFlagDeps, featureEnabled } from "@/lib/platform/experimental-features";

/**
 * `flows` (RAT-1787): one model of steps for every project, in place of a project kind. A flow is
 * a run's steps, grouped by conversation id, or by trace when there is none; a step is whatever
 * the spans show (a model call, a tool call, a search, an agent step, any other span). On, each
 * signal run stores the flows (`readings/trace-signals/flows`) and the console shows them. Off,
 * nothing is read or shown.
 *
 * A core switch (ADR-0004), off by default: the configuration without the edition's flags port,
 * else the edition decides it for the project.
 */
export const FLOWS_FLAG = "flows" as const;

/** Whether flows are on for this subject. Never throws: a failed decision is off. */
export function flowsOn(
  subject: FlagSubject,
  deps: Partial<FeatureFlagDeps> = {},
): Promise<boolean> {
  return featureEnabled(FLOWS_FLAG, subject, deps);
}
