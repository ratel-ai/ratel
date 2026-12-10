import { notFound } from "next/navigation";
import { Suspense } from "react";
import {
  type AgentDetailModel,
  AgentDetailView,
  type FlowAgent,
} from "@/components/console/agents/AgentDetailView";
import { EntityDetailSkeleton } from "@/components/console/agents/AgentsSkeletons";
import { DatabaseUnavailable } from "@/components/console/shell/DatabaseUnavailable";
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
import { projectEntitiesEnabledForProject } from "@/lib/views/project-entities/flag";
import { listAgentToolFailures, listAgentTools } from "@/lib/views/project-entities/queries";
import { type AgentsSearchParams, resolveAgentsPageContext } from "../context";

export const metadata = { title: "Agent" };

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

type AgentPageProps = {
  params: Promise<{ projectId: string; agent: string }>;
  searchParams: Promise<AgentsSearchParams>;
};

/**
 * One agent (RC-775): the key is the URL segment. The approved RP-25 design: the tools come
 * grouped by MCP server with their last error, the flow strip shows each neighbour's numbers, and
 * the corrections sit in the admin's Edit agent menu.
 *
 * Synchronous, so the prefetched App Shell carries its skeleton and a click shows it at once.
 */
export default function AgentPage(props: AgentPageProps) {
  return (
    <Suspense fallback={<EntityDetailSkeleton list="Agents" />}>
      <AgentPageContent {...props} />
    </Suspense>
  );
}

async function AgentPageContent({ params, searchParams }: AgentPageProps) {
  const { projectId, agent: segment } = await params;
  if (!(await projectEntitiesEnabledForProject(projectId))) notFound();
  if (!(await dbConfigured())) {
    return (
      <DatabaseUnavailable title="Agent">
        Agents become available once setup finishes.
      </DatabaseUnavailable>
    );
  }
  const context = await resolveAgentsPageContext(projectId, await searchParams);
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
      href: agentHref(project.id, edge[side], query),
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

  return (
    <AgentDetailView
      title={detail?.agent.displayName ?? key}
      listHref={agentsHref(project.id, query)}
      now={new Date().toISOString()}
      detail={model}
      failed={loaded === null}
      filters={{
        environments: loaded?.environments ?? [],
        environment,
        range: { preset: range.preset, from: range.from, to: range.to },
      }}
    />
  );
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
