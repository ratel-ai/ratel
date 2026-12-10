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
  "evalGate",
  "rankingCatalogDrift",
  "mcpApps",
  "agentsPages",
  "toolRunInsights",
  // Ratel sandboxes and evals on them, together. Owner: rstagi. Remove once `evals` is on for every
  // organization.
  "evals",
  // Owner: marcelloghiozzi (RTL-408). A project links its GitHub repository: each new commit is a
  // version, and only the evals a change touches run. See docs/github-repositories.md.
  "githubRepositories",
  // The Project Agent and the User Agent: the Agent tab, threads, cards and the agent operations
  // (ADR-0016). Owner: rstagi. Remove once `agents` is on for every organization.
  "agents",
  "sentimentAnalysis",
  "hallucinationDetection",
  // One failed-run rule on every surface (RP-1797): list_traces, get_run_stats, the Runs page and
  // Agent health. Owner: rstagi. Remove once `unifiedRunStatus` is on for every organization.
  "unifiedRunStatus",
  // Owner: rstagi (RP-1800). Agent health figures read the window they show: issues recomputed on
  // the shown window, a slow task compared with the other tasks, Calls work as the span tools count
  // failures. Remove once on for every organization.
  "healthFixedWindow",
  // Run steps (ADR-0020): every project read by the steps its traces show, not as a chat (Tasks ›
  // By steps, content asked only on step types seen, run timelines, the run-level issues). One
  // switch; off, as before #571. Owner: kayraucklnc.
  "runSteps",
  // Owner: kayra (RAT-1918). Prompts and models in the Catalog, their MCP operations and the
  // `GET /v1/agent-config` pull the SDK reads them from. Remove once on for every organization.
  "agentConfig",
  // Owner: berca (RTL-2168, ADR-0024 stage 4). RQL runs on ClickHouse for the tables of
  // `synthesis/rql/domain/engine.ts`; alert runs stay on Postgres. Needs a ClickHouse URL and the RQL
  // password. Remove with the Postgres side of RQL (stage 6).
  "rqlClickhouse",
  // Owner: berca (RTL-2168). A sample of RQL runs also runs on the other engine and logs a
  // difference in rows; the answer never changes. Remove with `rqlClickhouse`.
  "rqlClickhouseShadow",
] as const;

export type CoreFlag = (typeof CORE_FLAGS)[number];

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
