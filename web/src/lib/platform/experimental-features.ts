import { cache } from "react";
import { type Config, getConfig } from "@/config";
import { composition, OSS_EDITION } from "@/lib/composition/ports";
import {
  type CoreFlag,
  type FeatureFlagsPort,
  type FlagSubject,
  OSS_DEFAULT_ON,
  OSS_OPT_IN,
} from "@/lib/contracts/feature-flags";
import { timed } from "@/lib/contracts/timing-spans";
import { clickHouseReadyForReads, clickHouseReadyForRql } from "@/lib/platform/clickhouse/client";

/**
 * The settings a flag reads (`web/src/config.ts`): its forced value, `experimentalFeatures`, and
 * for a switch that needs a part of the deployment, that part (`telemetry` for the RQL switches).
 */
export type FlagConfig = Pick<Config, "flags" | "experimentalFeatures"> &
  Partial<Pick<Config, "telemetry">>;

/**
 * The switches that need a part of the deployment: off where it is missing, whatever forces them
 * (a flag, `RATEL_EXPERIMENTAL_FEATURES=1` or the edition), so every reader and `get_flag_status`
 * say the same. RQL runs on ClickHouse only with a ClickHouse URL and the RQL password; the agents
 * activity only with a ClickHouse URL and migrated telemetry tables.
 */
const DEPLOYMENT_NEEDS: Partial<Record<CoreFlag, (config: FlagConfig) => boolean>> = {
  rqlClickhouse: clickHouseReadyForRql,
  rqlClickhouseShadow: clickHouseReadyForRql,
  agentsClickhouse: clickHouseReadyForReads,
  agentsClickhouseShadow: clickHouseReadyForReads,
};

/** Whether this deployment has what the switch needs. */
export function deploymentCanRun(flag: CoreFlag, config: FlagConfig = getConfig()): boolean {
  return DEPLOYMENT_NEEDS[flag]?.(config) ?? true;
}

/** Decisions already made, keyed by flag and subject: one per request by default. */
export type FlagDecisions = Map<string, Promise<boolean>>;

/** What `featureEnabled` reads; the composition's by default, a test's own otherwise. */
export type FeatureFlagDeps = {
  config: FlagConfig;
  edition: string;
  port: FeatureFlagsPort | undefined;
  /**
   * Where decisions are kept. The request's own by default, also when the config passed is the
   * request's own `getConfig()`; none when a caller brings its own port, another config or another
   * edition, since those decisions are not the request's.
   */
  decisions: FlagDecisions | undefined;
};

/**
 * The decisions this request made (React `cache`): the shell and the page that check the same
 * flag for the same subject share one answer. Outside a render it is a new map each call.
 */
const requestFlagDecisions = cache((): FlagDecisions => new Map());

let decisionsForTests: FlagDecisions | undefined;

/** Tests only: the map that stands for one request's decisions outside a render. Returns the restore. */
export function setRequestFlagDecisionsForTests(next: FlagDecisions | undefined): () => void {
  const previous = decisionsForTests;
  decisionsForTests = next;
  return () => {
    decisionsForTests = previous;
  };
}

/** The key of one decision: the flag and every part of the subject. */
export function flagDecisionKey(flag: CoreFlag, subject: FlagSubject): string {
  return JSON.stringify([
    flag,
    subject.organizationId ?? null,
    subject.projectId ?? null,
    subject.actor ?? null,
  ]);
}

/** What a decision says about its subject on its span: the most specific part, with its id. */
export function flagSubjectAttribute(subject: FlagSubject): string {
  if (subject.actor) return `actor:${subject.actor}`;
  if (subject.projectId) return `project:${subject.projectId}`;
  if (subject.organizationId) return `organization:${subject.organizationId}`;
  return "none";
}

/**
 * The request's decisions when the caller reads what the request reads: the composition's port,
 * the request's own config (a helper's `getConfig()` default counts) and edition.
 */
function decisionsFor(deps: Partial<FeatureFlagDeps>): FlagDecisions | undefined {
  if ("decisions" in deps) return deps.decisions;
  if ("port" in deps) return undefined;
  if (deps.config && deps.config !== getConfig()) return undefined;
  if (deps.edition !== undefined && deps.edition !== composition.edition) return undefined;
  return decisionsForTests ?? requestFlagDecisions();
}

/**
 * Whether a core switch is on for whoever asks, decided once per request for each flag and
 * subject. Without the edition's `featureFlags` port, it is `experimentalFeatureEnabled`: the
 * deployment's configuration. With the port, a value the configuration forces comes first, either
 * way; otherwise the edition decides for this subject, and a failed read is off.
 */
export function featureEnabled(
  flag: CoreFlag,
  subject: FlagSubject,
  deps: Partial<FeatureFlagDeps> = {},
): Promise<boolean> {
  const decisions = decisionsFor(deps);
  if (!decisions) return decideFeature(flag, subject, deps);
  const key = flagDecisionKey(flag, subject);
  const known = decisions.get(key);
  if (known) return known;
  const decided = decideFeature(flag, subject, deps);
  decisions.set(key, decided);
  return decided;
}

/**
 * `featureEnabled`, for a caller to whom "off" and "not known" are not the same: it rejects when
 * the edition's read fails, and a request does not keep it. For a switch whose "off" lets
 * something through that "on" would stop.
 */
export function featureDecision(
  flag: CoreFlag,
  subject: FlagSubject,
  deps: Partial<FeatureFlagDeps> = {},
): Promise<boolean> {
  return decideFeature(flag, subject, deps, { failedReadIsOff: false });
}

/**
 * One decision, under its own `flag.enabled` span: a request makes it once per flag and subject.
 * A failed read of the edition is off, or rejects for `featureDecision`.
 */
async function decideFeature(
  flag: CoreFlag,
  subject: FlagSubject,
  deps: Partial<FeatureFlagDeps>,
  { failedReadIsOff = true }: { failedReadIsOff?: boolean } = {},
): Promise<boolean> {
  return timed(
    "flag.enabled",
    async (span) => {
      const config = deps.config ?? getConfig();
      if (!deploymentCanRun(flag, config)) {
        span.setAttribute("flag.source", "deployment");
        return false;
      }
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
      } catch (error) {
        if (!failedReadIsOff) throw error;
        return false;
      }
    },
    { attributes: { "flag.key": flag, "flag.subject": flagSubjectAttribute(subject) } },
  );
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
  if (!deploymentCanRun(flag, config)) return false;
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
  if (config.flags[flag] === false || !deploymentCanRun(flag, config)) return true;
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
