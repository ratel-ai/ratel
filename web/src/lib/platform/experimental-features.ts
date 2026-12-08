import { type Config, getConfig } from "@/config";
import { composition, OSS_EDITION } from "@/lib/composition/ports";
import {
  type CoreFlag,
  type FeatureFlagsPort,
  type FlagSubject,
  OSS_DEFAULT_ON,
  OSS_OPT_IN,
} from "@/lib/contracts/feature-flags";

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
  const config = deps.config ?? getConfig();
  const port = "port" in deps ? deps.port : composition.featureFlags;
  if (!port) return experimentalFeatureEnabled(flag, config, deps.edition ?? composition.edition);

  const forced = config.flags[flag];
  if (forced !== undefined) return forced;
  try {
    return await port.enabled(flag, subject);
  } catch {
    return false;
  }
}

/**
 * Whether a feature is on from the configuration alone. Its own flag decides, either way. Unset,
 * in the open-source edition: on for `OSS_DEFAULT_ON`, off for `OSS_OPT_IN`, and else
 * `experimentalFeatures`, the one switch for the rest. Cloud ignores both and keeps per-feature
 * control: off unless forced on.
 */
export function experimentalFeatureEnabled(
  flag: CoreFlag,
  config: FlagConfig = getConfig(),
  edition: string = composition.edition,
): boolean {
  const forced = config.flags[flag];
  if (forced !== undefined) return forced;
  if (edition !== OSS_EDITION) return false;
  if (OSS_DEFAULT_ON.includes(flag)) return true;
  if (OSS_OPT_IN.includes(flag)) return false;
  return config.experimentalFeatures;
}

/**
 * Whether a page behind a switch that is off says what to set, rather than answer 404: in the
 * open-source edition, when the configuration decides alone and leaves the switch unset (a fresh
 * install). A switch forced off stays a 404, and so does every page where an edition decides (its
 * port).
 */
export function showsTurnOnState(flag: CoreFlag, deps: Partial<FeatureFlagDeps> = {}): boolean {
  const config = deps.config ?? getConfig();
  const port = "port" in deps ? deps.port : composition.featureFlags;
  return (
    !port &&
    (deps.edition ?? composition.edition) === OSS_EDITION &&
    config.flags[flag] === undefined
  );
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
  const decided = await Promise.all(
    organizations.map(async ({ id }) =>
      (await featureEnabled(flag, { organizationId: id }, deps)) ? [id] : [],
    ),
  );
  return decided.flat();
}
