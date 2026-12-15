/**
 * The core's feature switches, and the optional port through which an edition decides them
 * (ADR-0004). Each switch has a semantic key; the deployment's configuration (`web/src/config.ts`,
 * `flags.<key>`) may force it on or off. Without the port each switch is that configured value for
 * the whole deployment (in the open-source edition also `experimentalFeatures`). With it, the
 * edition decides each switch for whoever asks, and a forced value still comes first. The core
 * reads them through `featureEnabled` (`lib/platform/experimental-features.ts`), never through the
 * port directly.
 */

/** Every switch the core reads, by its semantic key. */
export const CORE_FLAGS = [
  "mcpApps",
  // Ratel sandboxes and evals on them, together. Owner: rstagi. Remove once `evals` is on for every
  // organization.
  "evals",
  // Owner: berca (RTL-2168, ADR-0025 stage 4). RQL runs on ClickHouse for the tables of
  // `synthesis/rql/domain/engine.ts`; alert runs stay on Postgres. Needs a ClickHouse URL and the RQL
  // password. Remove with the Postgres side of RQL (stage 6).
  "rqlClickhouse",
  // Owner: berca (RTL-2168). A sample of RQL runs also runs on the other engine and logs a
  // difference in rows; the answer never changes. Remove with `rqlClickhouse`.
  "rqlClickhouseShadow",
] as const;

export type CoreFlag = (typeof CORE_FLAGS)[number];

/**
 * D4 (RTL-1080): the switches on by default in the open-source edition, without a port. They need
 * no setting to work.
 */
export const OSS_DEFAULT_ON: readonly CoreFlag[] = ["mcpApps"];

/**
 * The switches that need settings of their own, each named by its own `FF_*` only:
 * `experimentalFeatures` leaves them off, and their pages say what to set.
 */
export const OSS_OPT_IN: readonly CoreFlag[] = ["evals"];

/** Who asks. Each part is optional: a background job knows its project only. */
export type FlagSubject = {
  organizationId?: string;
  projectId?: string;
  /** The person or key that acts: a user's identity-provider id, or `project:<id>` for a key. */
  actor?: string;
};

export type FeatureFlagsPort = {
  /**
   * Whether a switch is on for this subject. It may reject: the core then treats the switch as
   * off (fail closed).
   */
  enabled(flag: CoreFlag, subject: FlagSubject): Promise<boolean>;
};
