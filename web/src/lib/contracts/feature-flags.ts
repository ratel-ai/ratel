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
  "rankingCatalogDrift",
  "mcpApps",
  // PII Redaction (ADR-0024): the Privacy tab of a project's Settings, and redaction in ingest for
  // the projects that turned it on there. Owner: berca. Remove once it is on for every organization.
  "piiRedaction",
  // Ratel sandboxes and evals on them, together. Owner: rstagi. Remove once `evals` is on for every
  // organization.
  "evals",
  "sentimentAnalysis",
  "hallucinationDetection",
  // Session issues, read from stored traces by rules (`readings/trace-problems`): the issues on
  // Agent health in Ratel's groups with the Pareto sentence, the fixes with proof in the traces,
  // archive and put back, the waits left out of speed rules, the wider coverage, and a run that ended
  // without an answer counted as failed by task completion. No model call. Owner: bercaakbayir.
  // Remove once it is on for every organization.
  "sessionIssues",
  // A model supports the session issues: Ratel's Project Agent investigates them where it has its
  // model, the single-call judge does elsewhere, and both ask the yes or no reads on projects that allow
  // content. A cause shows only after its check on the traces passes. Needs `sessionIssues` and a
  // model. Owner: bercaakbayir. Remove once it is on for every organization.
  "sessionIssueModel",
  // One failed-run rule on every surface (RP-1797): list_traces, get_run_stats, the Runs page and
  // Agent health. Owner: rstagi. Remove once `unifiedRunStatus` is on for every organization.
  "unifiedRunStatus",
  // Owner: marcelloghiozzi. `ratel connect`: a coding agent gets a project's ingest key into `.env`
  // without the key passing through the model (connect codes, the device flow, `/init.sh`). Remove
  // once on for every organization.
  "agentConnect",
  // Owner: rstagi. The isometric map of the Overview (one plate per GitHub repository, a card per
  // system with its failures, cost, p95 time and evals) in place of the flat agent flow map.
  // Remove once it is on for every organization.
  "isometricMap",
  // Owner: rstagi (RTL-2302). Improvements ask a person to act through one card per fix: a fix
  // that is ready or blocked opens one request, linked to the fix and to its card. Remove once it
  // is on for every organization.
  "fixRequests",
  // Owner: rstagi (RTL-2428). The project agent investigates each alert that fires: the event
  // triage run is tied to the incident, its finding is stored on the incident and posted in the
  // Slack thread of the alert message. Remove once it is on for every organization.
  "alertInvestigation",
  // Owner: rstagi. Ratel finds the MCP servers in the code of linked repositories and links each one
  // to its server key in the traces: Settings > Repositories, the `code_mcp_server_*` tools, and the
  // repository of a server on the Overview map. Remove once it is on for every organization.
  "codeMcpServers",
] as const;

export type CoreFlag = (typeof CORE_FLAGS)[number];

/**
 * D4 (RTL-1080): the switches on by default in the open-source edition, without a port. They need
 * no setting to work: with no model key they read rules only and send nothing.
 */
export const OSS_DEFAULT_ON: readonly CoreFlag[] = [
  "sentimentAnalysis",
  "hallucinationDetection",
  "mcpApps",
  "isometricMap",
];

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
