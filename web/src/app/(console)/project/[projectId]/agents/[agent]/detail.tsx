import { redirect } from "next/navigation";
import { cache } from "react";
import {
  AgentDetailActions,
  AgentDetailBody,
  type AgentDetailModel,
  type AgentDetailProps,
  AgentDetailTitle,
  type FlowAgent,
} from "@/components/console/agents/AgentDetailView";

import { DatabaseUnavailableNotice } from "@/components/console/shell/DatabaseUnavailable";
import { dbConfigured } from "@/lib/platform/db/request";
import { withStatementTimeout } from "@/lib/platform/db/statement-timeout";
import { loadOrFallback } from "@/lib/platform/resilient-read";
import { afterOutsideSupportSession } from "@/lib/platform/support-session";
import { trackProductEvent } from "@/lib/platform/telemetry";
import { createDrizzleAgentStore } from "@/lib/views/agents/adapters/drizzle-store";
import type { AgentDetail, AgentHandoff, AgentRow } from "@/lib/views/agents/domain/types";
import {
  agentHref,
  agentOverridesApiHref,
  agentsHref,
  agentTracesHref,
  parseAgentKey,
  traceStepHref,
} from "@/lib/views/agents/paths";
import { mcpServerHref } from "@/lib/views/mcp-servers/paths";
import {
  type AgentToolEntry,
  type AgentToolFailure,
  groupAgentTools,
  toolFailureKey,
} from "@/lib/views/project-entities/agents-model";
import { listAgentToolFailures, listAgentTools } from "@/lib/views/project-entities/queries";
import { sourceViewHrefs } from "@/lib/views/sources/param";
import { type AgentsSearchParams, resolveAgentsPageContext } from "../context";

type Loaded = {
  detail: AgentDetail | null;
  environments: string[];
  /** Every agent of the window, hidden ones too: the flow strip's numbers and the merge targets. */
  others: AgentRow[];
  tools: AgentToolEntry[];
  /** The newest failed calls of each tool: what the tools table opens. */
  failures: AgentToolFailure[];
  overrideName: string | null;
} | null;

export type AgentPageProps = {
  params: Promise<{ projectId: string; agent: string }>;
  searchParams: Promise<AgentsSearchParams>;
};

/** The list the detail page sits under: its route, not the window's data, decides it. */
export type SystemList = "agents" | "workflows";

/** What a detail page's Suspense boundaries read by: the address and the list it sits under. */
export type SystemRead = {
  projectId: string;
  agent: string;
  search: AgentsSearchParams;
  list: SystemList;
};

/** The header's title: the agent's name and its chips. */
export async function SystemName({ projectId, agent, search, list }: SystemRead) {
  const props = await readAgentDetail(projectId, agent, search, list);
  return props ? <AgentDetailTitle {...props} /> : list === "workflows" ? "Workflow" : "Agent";
}

/** The header's actions. */
export async function SystemActions({ projectId, agent, search, list }: SystemRead) {
  const props = await readAgentDetail(projectId, agent, search, list);
  return props ? <AgentDetailActions {...props} /> : null;
}

/** The page's body, or the notice without a database. */
export async function SystemBody({ projectId, agent, search, list }: SystemRead) {
  const props = await readAgentDetail(projectId, agent, search, list);
  if (!props)
    return (
      <DatabaseUnavailableNotice>
        Agents become available once setup finishes.
      </DatabaseUnavailableNotice>
    );
  return <AgentDetailBody {...props} />;
}

/**
 * One agent's page, read once per request (React `cache`): a page that draws its header first
 * reads it in each Suspense of the header and in the body. Null without a database.
 */
export const readAgentDetail = cache(
  async (
    projectId: string,
    segment: string,
    search: AgentsSearchParams,
    list: SystemList,
  ): Promise<AgentDetailProps | null> => {
    if (!(await dbConfigured())) return null;
    return loadAgentDetail(projectId, segment, search, list);
  },
);

async function loadAgentDetail(
  projectId: string,
  segment: string,
  search: AgentsSearchParams,
  list: SystemList,
): Promise<AgentDetailProps> {
  const context = await resolveAgentsPageContext(projectId, search);
  const { project, organization, range, environment, window, query, canEdit } = context;
  const key = parseAgentKey(segment);

  const loaded = await loadOrFallback<Loaded>({
    operation: "agent_detail",
    distinctId: `project:${project.id}`,
    fallback: null,
    load: () =>
      withStatementTimeout(
        async (db) => {
          const store = createDrizzleAgentStore(db);
          const [detail, environments, overrides, list] = await Promise.all([
            store.getAgent(project.id, key, window),
            store.listAgentEnvironments(project.id, window),
            store.listOverrides(project.id),
            store.listAgents(project.id, window, { showHidden: true }),
          ]);
          const sources = detail ? [detail.agent.key, ...detail.agent.mergedKeys] : [];
          const [tools, failures] = detail
            ? await Promise.all([
                listAgentTools(project.id, sources, window, db),
                listAgentToolFailures(project.id, sources, window, db),
              ])
            : [[], []];
          const overrideName =
            overrides.find((row) => row.agentKey === detail?.agent.key)?.displayName ?? null;
          return { detail, environments, others: list.agents, tools, failures, overrideName };
        },
        { operation: "agent_detail" },
      ),
  });
  const detail = loaded?.detail ?? null;
  // A workflow opened under Agents (an older link, the topology map) moves to its own list.
  if (list === "agents" && detail?.agent.workflow)
    redirect(agentHref(project.id, key, { ...query, workflow: true }));

  await afterOutsideSupportSession(() =>
    trackProductEvent(
      "agents_viewed",
      { externalId: context.externalId, orgId: organization.id, projectId: project.id },
      {
        view: "detail",
        agents: detail ? 1 : 0,
        handoffs: (detail?.callers.length ?? 0) + (detail?.callees.length ?? 0),
        environment_filtered: environment !== null,
      },
    ),
  );

  const byKey = new Map((loaded?.others ?? []).map((row) => [row.key, row]));
  const flow = (edge: AgentHandoff, side: "from" | "to"): FlowAgent => {
    const other = byKey.get(edge[side]);
    return {
      key: edge[side],
      name: side === "from" ? edge.fromName : edge.toName,
      count: edge.count,
      href: agentHref(project.id, edge[side], { ...query, workflow: other?.workflow }),
      runs: other?.calls ?? null,
      errorRate: other?.errorRate ?? null,
    };
  };
  const keys = detail ? [detail.agent.key, ...detail.agent.mergedKeys] : [];
  const traces = agentTracesHref(project.id, keys, query);
  const groups = groupAgentTools(loaded?.tools ?? []);
  const model: AgentDetailModel | null = detail
    ? {
        agent: {
          ...detail.agent,
          firstSeenAt: detail.agent.firstSeenAt.toISOString(),
          lastSeenAt: detail.agent.lastSeenAt.toISOString(),
        },
        role: detail.callers.length > 0 ? "sub-agent" : detail.callees.length > 0 ? "entry" : null,
        mcpServers: detail.mcpServers.length,
        callers: detail.callers.map((edge) => flow(edge, "from")),
        callees: detail.callees.map((edge) => flow(edge, "to")),
        tools: groups,
        failures: failedCallsByTool(project.id, loaded?.failures ?? []),
        serverHrefs: Object.fromEntries(
          groups
            .filter((group) => group.server !== null)
            .map((group) => [
              group.server,
              mcpServerHref(project.id, group.server as string, { ...query, role: "consumed" }),
            ]),
        ),
        links: { traces, failures: `${traces}${traces.includes("?") ? "&" : "?"}status=failed` },
        ...(canEdit
          ? {
              edit: {
                apiHref: agentOverridesApiHref(project.id),
                displayName: loaded?.overrideName ?? null,
                mergeTargets: (loaded?.others ?? [])
                  .filter((row) => row.key !== detail.agent.key)
                  .map((row) => ({ key: row.key, name: row.displayName })),
              },
            }
          : {}),
      }
    : null;

  return {
    title: detail?.agent.displayName ?? key,
    sourceViews: sourceViewHrefs(project.id, { agentKey: key }),
    listLabel: list === "workflows" ? "Workflows" : "Agents",
    listHref: agentsHref(project.id, { ...query, workflow: list === "workflows" }),
    now: new Date().toISOString(),
    detail: model,
    failed: loaded === null,
    filters: {
      environments: loaded?.environments ?? [],
      environment,
      range: { preset: range.preset, from: range.from, to: range.to },
    },
  };
}

/** The failed calls of each tool row, keyed as the table finds them (`toolFailureKey`), newest first. */
function failedCallsByTool(
  projectId: string,
  failures: readonly AgentToolFailure[],
): AgentDetailModel["failures"] {
  const out: AgentDetailModel["failures"] = {};
  for (const failure of failures) {
    const key = toolFailureKey(failure.server, failure.tool);
    out[key] = [
      ...(out[key] ?? []),
      {
        spanId: failure.spanId,
        at: failure.at.toISOString(),
        durationMs: failure.durationMs,
        errorType: failure.errorType,
        message: failure.message,
        input: failure.input,
        output: failure.output,
        href: traceStepHref(projectId, failure.traceId, failure.spanId),
      },
    ];
  }
  return out;
}
