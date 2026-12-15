import { OSS_EDITION } from "@/lib/composition";
import { composition } from "@/lib/composition/ports";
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
import { developerOperations } from "@/lib/mcp/operations/developer";
import {
  adaptEditionOperations,
  editionRegistrations,
  placeEditionOperations,
} from "@/lib/mcp/operations/edition";
import { evalDatasetsOperations } from "@/lib/mcp/operations/eval-datasets";
import { evalsOperations } from "@/lib/mcp/operations/evals";
import { experimentOperations } from "@/lib/mcp/operations/experiments";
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
import { playgroundOperations } from "@/lib/mcp/operations/playground";
import { projectAgentOperations } from "@/lib/mcp/operations/project-agent";
import { qualityOperations } from "@/lib/mcp/operations/quality";
import { rankingOperations } from "@/lib/mcp/operations/ranking";
import {
  ratelCloudOperations,
  ratelCloudSimulatedOperations,
} from "@/lib/mcp/operations/ratel-cloud";
import { repositoryOperations } from "@/lib/mcp/operations/repositories";
import { runsOperations } from "@/lib/mcp/operations/runs";
import { sandboxOperations } from "@/lib/mcp/operations/sandboxes";
import { scopeOperations } from "@/lib/mcp/operations/scope";
import { shipOperations } from "@/lib/mcp/operations/ship";
import { toolCallOperations } from "@/lib/mcp/operations/tool-calls";
import {
  toolCrafterOperations,
  toolCrafterWriteOperations,
} from "@/lib/mcp/operations/tool-crafter";
import { toolExplorerOperations } from "@/lib/mcp/operations/tool-explorer";
import { userAgentOperations } from "@/lib/mcp/operations/user-agent";
import { writeOperations } from "@/lib/mcp/operations/writes";
import { runtimeWriteOperations } from "@/lib/mcp/operations/writes-runtime";
import { buildRegistry, type McpOperation, type Registry } from "@/lib/mcp/registry";
import { clickHouseEnabled } from "@/lib/platform/clickhouse/client";
import { archiveOperations } from "./archive";
import { issueFindingOperations } from "./issue-finding";

export interface AssembleOptions {
  /** Omit write operations, for a read-only deployment or a read-only test. */
  includeWrites?: boolean;
  /**
   * List the ClickHouse copy tools (`get_clickhouse_sync_status`, `backfill_project_telemetry`).
   * By default on exactly when the deployment has a ClickHouse URL; without one they do not exist.
   */
  clickhouse?: boolean;
  /**
   * The Project Agent's own toolset: of the agent tools, only the routine tools, so it reads the
   * routines and proposes one (`create_agent_routine`). Without it, every agent tool is listed.
   */
  projectAgentToolset?: boolean;
}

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
    ...overviewOperations(),
    ...catalogOperations(),
    ...agentConfigOperations(),
    ...observabilityOperations(),
    ...runsOperations(),
    ...mcpServersOperations(),
    ...agentsOperations(),
    ...healthOperations(),
    ...archiveOperations(),
    // `record_issue_finding` and `propose_session_issue`: only the Project Agent's own toolset may call them.
    ...(options.projectAgentToolset ? issueFindingOperations() : []),
    ...intentsOperations(),
    ...calibrationOperations(),
    ...experimentOperations(),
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
    ...playgroundOperations(),
    ...shipOperations(),
    ...repositoryOperations(),
    ...sandboxOperations(),
    ...evalsOperations(),
    ...evalDatasetsOperations(),
    ...(options.projectAgentToolset
      ? []
      : [
          ...projectAgentOperations(),
          ...agentCardOperations(),
          ...agentApprovalOperations(),
          ...agentMemoryOperations(),
          ...agentSlackOperations(),
          ...userAgentOperations(),
          ...overviewSetupOperations(),
        ]),
    ...agentRoutineOperations(),
    ...loopReadOperations(),
    ...loopTaskReadOperations(),
    ...loopEvalSetReadOperations(),
    ...scorerReadOperations(),
    ...alertReadOperations(),
    ...dashboardReadOperations(),
    ...rqlOperations(),
    ...askOperations(),
    ...dashboardTemplateOperations(),
    ...locationReadOperations(),
    ...propertyReadOperations(),
    ...attributeMappingReadOperations(),
    ...writeOperations(),
    ...overviewWriteOperations(),
    ...runtimeWriteOperations(),
    ...toolCrafterWriteOperations(),
    ...loopWriteOperations(),
    ...loopTaskWriteOperations(),
    ...loopEvalSetWriteOperations(),
    ...scorerWriteOperations(),
    ...alertWriteOperations(),
    ...dashboardWriteOperations(),
    ...locationWriteOperations(),
    ...propertyWriteOperations(),
    ...attributeMappingWriteOperations(),
    ...((options.clickhouse ?? clickHouseEnabled()) ? clickHouseOperations() : []),
  ];
  const operations = placeEditionOperations(core, adaptEditionOperations(registrations, core));
  return includeWrites ? operations : operations.filter((operation) => !operation.mutates);
}

/**
 * How many tools an agent is offered with these options: every operation, plus `whoami`. With the
 * defaults, server.test.ts pins it to the server's own tools/list.
 */
export function agentToolCount(options: AssembleOptions = {}): number {
  return assembleOperations(options).length + 1;
}

/** Build a registry for one request. */
export function buildRequestRegistry(options: AssembleOptions = {}): Registry {
  return buildRegistry(assembleOperations(options));
}
