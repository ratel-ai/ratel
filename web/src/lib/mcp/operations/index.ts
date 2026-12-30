import { OSS_EDITION } from "@/lib/composition";
import { composition } from "@/lib/composition/ports";
import type { CoreFlag, FlagSubject } from "@/lib/contracts/feature-flags";
import type { Registration } from "@/lib/contracts/registry";
import { accountOperations } from "@/lib/mcp/operations/account";
import { agentApprovalOperations } from "@/lib/mcp/operations/agent-approvals";
import { agentCardOperations } from "@/lib/mcp/operations/agent-cards";
import { agentConfigOperations } from "@/lib/mcp/operations/agent-config";
import { agentMemoryOperations } from "@/lib/mcp/operations/agent-memory";
import { agentRoutineOperations } from "@/lib/mcp/operations/agent-routines";
import { agentSlackOperations } from "@/lib/mcp/operations/agent-slack";
import { agentsOperations } from "@/lib/mcp/operations/agents";
import { calibrationOperations } from "@/lib/mcp/operations/calibration";
import { catalogOperations } from "@/lib/mcp/operations/catalog";
import { codeMcpServerOperations } from "@/lib/mcp/operations/code-mcp-servers";
import { developerOperations } from "@/lib/mcp/operations/developer";
import {
  adaptEditionOperations,
  editionRegistrations,
  placeEditionOperations,
} from "@/lib/mcp/operations/edition";
import { evalDatasetsOperations } from "@/lib/mcp/operations/eval-datasets";
import { evalsOperations } from "@/lib/mcp/operations/evals";
import { evalsServerOperations } from "@/lib/mcp/operations/evals-servers";
import { experimentOperations } from "@/lib/mcp/operations/experiments";
import { harnessOperations } from "@/lib/mcp/operations/harness";
import { healthOperations } from "@/lib/mcp/operations/health";
import { improvementOperations } from "@/lib/mcp/operations/improvement";
import { intentsOperations } from "@/lib/mcp/operations/intents";
import { joinsOperations } from "@/lib/mcp/operations/joins";
import { loopReadOperations, loopWriteOperations } from "@/lib/mcp/operations/loop";
import {
  loopEvalSetReadOperations,
  loopEvalSetWriteOperations,
} from "@/lib/mcp/operations/loop/eval-sets";
import { loopTaskReadOperations, loopTaskWriteOperations } from "@/lib/mcp/operations/loop/tasks";
import { mapShapesOperations } from "@/lib/mcp/operations/map-shapes";
import { mcpServersOperations } from "@/lib/mcp/operations/mcp-servers";
import { memberOperations } from "@/lib/mcp/operations/members";
import { agentDraftOperations } from "@/lib/mcp/operations/monitoring/agent-drafts";
import { alertReadOperations, alertWriteOperations } from "@/lib/mcp/operations/monitoring/alerts";
import { askOperations } from "@/lib/mcp/operations/monitoring/ask";
import {
  attributeMappingReadOperations,
  attributeMappingWriteOperations,
} from "@/lib/mcp/operations/monitoring/attribute-mappings";
import { clickHouseOperations } from "@/lib/mcp/operations/monitoring/clickhouse";
import {
  dashboardReadOperations,
  dashboardTemplateOperations,
  dashboardWriteOperations,
} from "@/lib/mcp/operations/monitoring/dashboards";
import {
  locationReadOperations,
  locationWriteOperations,
} from "@/lib/mcp/operations/monitoring/locations";
import {
  propertyReadOperations,
  propertyWriteOperations,
} from "@/lib/mcp/operations/monitoring/properties";
import { rqlOperations } from "@/lib/mcp/operations/monitoring/rql";
import {
  scorerReadOperations,
  scorerWriteOperations,
} from "@/lib/mcp/operations/monitoring/scorers";
import { observabilityOperations } from "@/lib/mcp/operations/observability";
import { onboardingOperations } from "@/lib/mcp/operations/onboarding";
import { overviewOperations, overviewWriteOperations } from "@/lib/mcp/operations/overview";
import { overviewSetupOperations } from "@/lib/mcp/operations/overview-setup";
import { projectAgentOperations } from "@/lib/mcp/operations/project-agent";
import { qualityOperations } from "@/lib/mcp/operations/quality";
import { rankingOperations } from "@/lib/mcp/operations/ranking";
import {
  ratelCloudOperations,
  ratelCloudSimulatedOperations,
} from "@/lib/mcp/operations/ratel-cloud";
import { repositoryOperations } from "@/lib/mcp/operations/repositories";
import { rootCausesOperations } from "@/lib/mcp/operations/root-causes";
import { runsOperations } from "@/lib/mcp/operations/runs";
import { sandboxOperations } from "@/lib/mcp/operations/sandboxes";
import { scopeOperations } from "@/lib/mcp/operations/scope";
import { shipOperations } from "@/lib/mcp/operations/ship";
import { showOperations } from "@/lib/mcp/operations/show";
import { taskEconomicsOperations } from "@/lib/mcp/operations/task-economics";
import { toolCallOperations } from "@/lib/mcp/operations/tool-calls";
import {
  toolCrafterOperations,
  toolCrafterWriteOperations,
} from "@/lib/mcp/operations/tool-crafter";
import { toolExplorerOperations } from "@/lib/mcp/operations/tool-explorer";
import { userAgentOperations } from "@/lib/mcp/operations/user-agent";
import { writeOperations } from "@/lib/mcp/operations/writes";
import { runtimeWriteOperations } from "@/lib/mcp/operations/writes-runtime";
import {
  buildRegistry,
  listedWithoutViews,
  type McpOperation,
  type Registry,
} from "@/lib/mcp/registry";
import { clickHouseEnabled } from "@/lib/platform/clickhouse/client";
import { type FeatureFlagDeps, featureEnabled } from "@/lib/platform/experimental-features";
import { archiveOperations } from "./archive";
import { issueFindingOperations } from "./issue-finding";
import { fixRequestOperations } from "./loop/fix-requests";
import { promptEditOperations } from "./loop/prompt-edits";

const SANDBOX_BUILD_PREFIX = "sandbox_build_";

export interface AssembleOptions {
  /** Omit write operations, for a read-only deployment or a read-only test. */
  includeWrites?: boolean;
  /**
   * List the Ratel sandbox tools and the eval tools (`evals` flag of the caller, one flag for
   * both). Off, they do not exist.
   */
  evals?: boolean;
  /**
   * List the ClickHouse tool (`get_clickhouse_sync_status`).
   * By default on exactly when the deployment has a ClickHouse URL; without one they do not exist.
   */
  clickhouse?: boolean;
  /**
   * The Project Agent's own toolset: of the agent tools, only the routine tools, so it reads the
   * routines and proposes one (`create_agent_routine`). Without it, every agent tool is listed.
   */
  projectAgentToolset?: boolean;
  /** List `get_session_issues` (`sessionIssues` of the caller). Off, it does not exist. */
  sessionIssues?: boolean;
  /** List `set_issue_archived` and `set_fix_archived` (`sessionIssues` of the caller). Off, they do not exist. */
  issueArchive?: boolean;
  /**
   * List `record_issue_finding` and `propose_session_issue` (`sessionIssueModel`), on top of
   * `projectAgentToolset`: only the Project Agent's own toolset may call them. Off, they do not exist.
   */
  sessionIssueAgent?: boolean;
  /** List `list_fix_requests` and `decide_fix_request` (`fixRequests` of the caller). Off, they do not exist. */
  fixRequests?: boolean;
  /** List the tools of the Harness optimizer (`harness` of the caller). Off, they do not exist. */
  harness?: boolean;
}

/** The session issues tool `sessionIssues` lists; the rest of Agent health's tools are always listed. */
const SESSION_ISSUES_OPERATION = "get_session_issues";

/**
 * Tools of other modules whose answer can hold what an agent wrote (a finding), and `show`, which
 * draws what any tool answers. A module that is about the agents' work as a whole (their records,
 * the improvement loop: a finding is the title of its fix, in each task, shipment and lineage) goes
 * through `ofAgents` below.
 */
const READ_AGENT_TEXT: ReadonlySet<string> = new Set([
  SESSION_ISSUES_OPERATION,
  "list_incidents",
  "get_incident",
  "show",
]);

/**
 * Every console surface's tools, in the order the console's navigation lists
 * them. A module may mix reads and writes; `includeWrites: false` drops every
 * operation that declares `mutates`, which the contract test pins.
 *
 * Owned (ADR-0004): an edition's tools (`registrations`, read through the
 * composition) are listed after the core tool each names; `edition.ts` refuses
 * a bad one. The open-source edition has none, so the list is the core's.
 */
export function assembleOperations(
  options: AssembleOptions = {},
  registrations: readonly Registration[] = editionRegistrations(),
): McpOperation[] {
  const includeWrites = options.includeWrites ?? true;
  const core = [
    ...scopeOperations(),
    // A person's setup tools: the agents' own toolsets never had them.
    ...(options.projectAgentToolset ? [] : [...onboardingOperations(), ...agentDraftOperations()]),
    ...ofAgents(overviewOperations()),
    ...catalogOperations(),
    ...agentConfigOperations(),
    ...observabilityOperations(),
    ...runsOperations(),
    // Always listed; refused at call time while `sentimentAnalysis` is off.
    ...rootCausesOperations(),
    ...mcpServersOperations(),
    ...agentsOperations(),
    ...healthOperations().filter(
      (operation) => options.sessionIssues || operation.id !== SESSION_ISSUES_OPERATION,
    ),
    // What to fix first names issues, as Agent health lists them.
    ...ofAgents(taskEconomicsOperations()),
    ...(options.issueArchive ? ofAgents(archiveOperations()) : []),
    ...(options.projectAgentToolset && options.sessionIssueAgent
      ? ofAgents(issueFindingOperations())
      : []),
    ...intentsOperations(),
    ...calibrationOperations(),
    ...ofAgents(experimentOperations()),
    ...improvementOperations(),
    ...qualityOperations(),
    ...rankingOperations(),
    ...toolExplorerOperations(),
    ...toolCrafterOperations(),
    ...accountOperations(),
    // The open-source edition's Members (ADR-0027); the Cloud edition has its own.
    ...(composition.edition === OSS_EDITION ? memberOperations() : []),
    ...ratelCloudOperations(),
    ...ratelCloudSimulatedOperations(),
    ...developerOperations(),
    ...toolCallOperations(),
    ...joinsOperations(),
    // `get_session` too: its What-if lists the open fixes by their titles.
    ...ofAgents(shipOperations()),
    // The simulated sandbox builds (`sandbox_build_*`) make sandboxes, so they come with `evals`.
    ...repositoryOperations().filter(
      (operation) => options.evals || !operation.id.startsWith(SANDBOX_BUILD_PREFIX),
    ),
    ...codeMcpServerOperations(),
    ...(options.evals
      ? [
          ...sandboxOperations(),
          ...evalsOperations(),
          ...evalDatasetsOperations(),
          ...evalsServerOperations(),
        ]
      : []),
    ...(options.projectAgentToolset
      ? []
      : ofAgents([
          ...projectAgentOperations(),
          ...agentCardOperations(),
          ...agentApprovalOperations(),
          ...agentMemoryOperations(),
          ...agentSlackOperations(),
          ...userAgentOperations(),
          ...overviewSetupOperations(),
        ])),
    ...ofAgents(agentRoutineOperations()),
    ...ofAgents(loopReadOperations()),
    ...ofAgents(loopTaskReadOperations()),
    ...ofAgents(loopEvalSetReadOperations()),
    ...scorerReadOperations(),
    ...alertReadOperations(),
    ...dashboardReadOperations(),
    // A card of what the reads above answer, for a client that shows views.
    ...showOperations(),
    ...rqlOperations(),
    ...ofAgents(askOperations()),
    ...dashboardTemplateOperations(),
    ...locationReadOperations(),
    ...mapShapesOperations(),
    ...propertyReadOperations(),
    ...attributeMappingReadOperations(),
    ...writeOperations(),
    ...ofAgents(overviewWriteOperations()),
    ...runtimeWriteOperations(),
    ...toolCrafterWriteOperations(),
    ...ofAgents(loopWriteOperations()),
    ...(options.fixRequests
      ? ofAgents([...fixRequestOperations(), ...promptEditOperations()])
      : []),
    ...(options.harness ? ofAgents(harnessOperations()) : []),
    ...ofAgents(loopTaskWriteOperations()),
    ...ofAgents(loopEvalSetWriteOperations()),
    ...scorerWriteOperations(),
    ...alertWriteOperations(),
    ...dashboardWriteOperations(),
    ...locationWriteOperations(),
    ...propertyWriteOperations(),
    ...attributeMappingWriteOperations(),
    ...((options.clickhouse ?? clickHouseEnabled()) ? clickHouseOperations() : []),
  ].map((operation) => (READ_AGENT_TEXT.has(operation.id) ? asAgentText(operation) : operation));
  const operations = placeEditionOperations(core, adaptEditionOperations(registrations, core));
  return includeWrites ? operations : operations.filter((operation) => !operation.mutates);
}

function ofAgents(operations: readonly McpOperation[]): McpOperation[] {
  return operations.map(asAgentText);
}

function asAgentText(operation: McpOperation): McpOperation {
  return { ...operation, agentText: true };
}

/**
 * How many tools an agent is offered with these switches: every operation but
 * the ones for MCP Apps views alone (a view's own reads, `show`), plus `whoami`.
 * With no switches it is the flag-off count, which flag-off.test.ts pins to the
 * server's own tools/list.
 */
export function agentToolCount(options: AssembleOptions = {}): number {
  return assembleOperations(options).filter(listedWithoutViews).length + 1;
}

/** The switches that add tools to an agent's list, as the MCP route decides them. */
const TOOL_SWITCHES = {
  evals: "evals",
  sessionIssues: "sessionIssues",
  issueArchive: "sessionIssues",
  fixRequests: "fixRequests",
  harness: "harness",
} as const satisfies Partial<Record<keyof AssembleOptions, CoreFlag>>;

/**
 * How many tools an agent gets in this organization or project, with the switches decided for it
 * (`RATEL_EXPERIMENTAL_FEATURES=1` turns them all on in the open-source edition). The Integrations
 * and MCP pages state it. A failed decision counts the switch as off, as the route does.
 */
export async function agentToolCountFor(
  subject: FlagSubject,
  deps: Partial<FeatureFlagDeps> = {},
): Promise<number> {
  const decided = await Promise.all(
    Object.entries(TOOL_SWITCHES).map(async ([option, flag]) => {
      const on = await featureEnabled(flag, subject, deps).catch(() => false);
      return [option, on] as const;
    }),
  );
  return agentToolCount(Object.fromEntries(decided) as AssembleOptions);
}

/** Build a registry for one request. */
export function buildRequestRegistry(options: AssembleOptions = {}): Registry {
  return buildRegistry(assembleOperations(options));
}
