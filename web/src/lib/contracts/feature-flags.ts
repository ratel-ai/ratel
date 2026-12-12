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
  // PII Redaction (ADR-0024): the Privacy tab of a project's Settings, and redaction in ingest for
  // the projects that turned it on there. Owner: berca. Remove once it is on for every organization.
  "piiRedaction",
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
  // Session issues, read from stored traces by rules (`readings/trace-problems`): the issues on
  // Agent health in Ratel's groups with the Pareto sentence, the fixes with proof in the traces,
  // archive and put back, the waits left out of speed rules, the wider coverage, and a run that ended
  // without an answer counted as failed by task completion. No model call. Owner: bercaakbayir.
  // Remove once it is on for every organization.
  "sessionIssues",
  // A model supports the session issues: Ratel's Project Agent investigates them where `agents` is
  // on, the single-call judge does elsewhere, and both ask the yes or no reads on projects that allow
  // content. A cause shows only after its check on the traces passes. Needs `sessionIssues` and a
  // model. Owner: bercaakbayir. Remove once it is on for every organization.
  "sessionIssueModel",
  // One failed-run rule on every surface (RP-1797): list_traces, get_run_stats, the Runs page and
  // Agent health. Owner: rstagi. Remove once `unifiedRunStatus` is on for every organization.
  "unifiedRunStatus",
  // Owner: rstagi (RP-1800). Agent health figures read the window they show: issues recomputed on
  // the shown window, a slow task compared with the other tasks, Calls work as the span tools count
  // failures. Remove once on for every organization.
  "healthFixedWindow",
  // Owner: rstagi. Agent health reads the runs that call no tool: Completed and the Health score
  // count them, the failed and the slow steps stand in for the empty tool figures, and the page
  // asks for tool spans only where a run span would not do. Remove once on for every organization.
  "toollessRunHealth",
  // Owner: kayra (RAT-1918). Prompts and models in the Catalog, their MCP operations and the
  // `GET /v1/agent-config` pull the SDK reads them from. Remove once on for every organization.
  "agentConfig",
  // Owner: marcelloghiozzi. The onboarding flow: its steps read from the project's data, the
  // onboarding MCP operations, and an empty organization landing on /onboarding instead of the
  // sample project. Remove once on for every organization.
  "onboardingFlow",
  // Owner: marcelloghiozzi. `ratel connect`: a coding agent gets a project's ingest key into `.env`
  // without the key passing through the model (connect codes, the device flow, `/init.sh`). Remove
  // once on for every organization.
  "agentConnect",
  // Owner: marcelloghiozzi. The Overview's agent without a chat: the page shows the cards and no
  // text box, asks in the HUD come back as cards or rearrange the member's own layout (Undo),
  // Edit on a card makes a card that replaces it, Accept applies the card as read. Needs `agents`. Remove once on for every organization.
  "overviewSetup",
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
 * no setting to work: with no model key they read rules only and send nothing.
 */
export const OSS_DEFAULT_ON: readonly CoreFlag[] = [
  "sentimentAnalysis",
  "hallucinationDetection",
  "toolRunInsights",
  "mcpApps",
];

/**
 * The switches that need settings of their own, each named by its own `FF_*` only:
 * `experimentalFeatures` leaves them off, and their pages say what to set.
 */
export const OSS_OPT_IN: readonly CoreFlag[] = ["githubRepositories", "agents", "evals"];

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
