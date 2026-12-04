import { type Config, getConfig } from "@/config";
import { composition, OSS_EDITION } from "@/lib/composition/ports";
import type { CoreFlag, FeatureFlagsPort, FlagSubject } from "@/lib/contracts/feature-flags";
import { timed } from "@/lib/contracts/timing-spans";

/** The settings a flag reads (`web/src/config.ts`): its forced value, and `experimentalFeatures`. */
export type FlagConfig = Pick<Config, "flags" | "experimentalFeatures">;

/** What `featureEnabled` reads; the composition's by default, a test's own otherwise. */
export type FeatureFlagDeps = {
  config: FlagConfig;
  edition: string;
  port: FeatureFlagsPort | undefined;
};

/**
 * Whether a core switch is on for whoever asks. Without the edition's `featureFlags` port, it is
 * `experimentalFeatureEnabled`: the deployment's configuration. With the port, a value the
 * configuration forces comes first, either way; otherwise the edition decides for this subject,
 * and a failed read is off.
 */
export async function featureEnabled(
  flag: CoreFlag,
  subject: FlagSubject,
  deps: Partial<FeatureFlagDeps> = {},
): Promise<boolean> {
  return timed(
    "flag.enabled",
    async (span) => {
      const config = deps.config ?? getConfig();
      const port = "port" in deps ? deps.port : composition.featureFlags;
      if (!port) {
        span.setAttribute("flag.source", "config");
        return experimentalFeatureEnabled(flag, config, deps.edition ?? composition.edition);
      }
      const forced = config.flags[flag];
      if (forced !== undefined) {
        span.setAttribute("flag.source", "forced");
        return forced;
      }
      span.setAttribute("flag.source", "edition");
      try {
        return await port.enabled(flag, subject);
      } catch {
        return false;
      }
    },
    { attributes: { "flag.key": flag } },
  );
}

/**
 * Whether an experimental feature is on: its own flag, or, in the open-source edition,
 * `experimentalFeatures`, the one switch for all of them. Cloud ignores the switch and keeps
 * per-feature control.
 */
export function experimentalFeatureEnabled(
  flag: CoreFlag,
  config: FlagConfig = getConfig(),
  edition: string = composition.edition,
): boolean {
  if (config.flags[flag] === true) return true;
  return edition === OSS_EDITION && config.experimentalFeatures;
}

/** Whether the switch is off for every project, known with no project: a route can answer 404 first. */
export function featureOffForAll(flag: CoreFlag, deps: Partial<FeatureFlagDeps> = {}): boolean {
  const config = deps.config ?? getConfig();
  if (config.flags[flag] === false) return true;
  const port = "port" in deps ? deps.port : composition.featureFlags;
  return !port && !experimentalFeatureEnabled(flag, config, deps.edition);
}

/** The organizations that have the switch on. A failed decision is off. */
export async function organizationIdsWithFeature(
  flag: CoreFlag,
  organizations: ReadonlyArray<{ id: string }>,
  deps: Partial<FeatureFlagDeps> = {},
): Promise<string[]> {
  return timed(
    "flag.organizations",
    async () => {
      const decided = await Promise.all(
        organizations.map(async ({ id }) =>
          (await featureEnabled(flag, { organizationId: id }, deps)) ? [id] : [],
        ),
      );
      return decided.flat();
    },
    { attributes: { "flag.key": flag, "flag.organizations": organizations.length } },
  );
}
