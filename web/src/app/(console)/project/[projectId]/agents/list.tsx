import { cache } from "react";
import { AgentsBody, type AgentsViewProps } from "@/components/console/agents/AgentsView";
import { WindowControl } from "@/components/console/agents/EntityFilters";
import { DatabaseUnavailableNotice } from "@/components/console/shell/DatabaseUnavailable";
import { dbConfigured } from "@/lib/platform/db/request";
import { withStatementTimeout } from "@/lib/platform/db/statement-timeout";
import { loadOrFallback } from "@/lib/platform/resilient-read";
import { afterOutsideSupportSession } from "@/lib/platform/support-session";
import { trackProductEvent } from "@/lib/platform/telemetry";
import { createAgentStore } from "@/lib/views/agents/activity-source";
import { overrideView } from "@/lib/views/agents/domain/overrides";
import type { AgentActivity } from "@/lib/views/agents/domain/types";
import { agentHref } from "@/lib/views/agents/paths";
import { listRows } from "@/lib/views/agents/systems";
import { windowDays } from "@/lib/views/project-entities/days";
import { countAgentMcpServers } from "@/lib/views/project-entities/queries";
import { type AgentsSearchParams, agentsRange, resolveAgentsPageContext } from "./context";

type Loaded = (AgentActivity & { mcpServers: Map<string, number> }) | null;

export type AgentsPageProps = {
  params: Promise<{ projectId: string }>;
  searchParams: Promise<AgentsSearchParams>;
};

/** The window the address names, for the header: it needs no read. */
export function SystemsWindow({ search }: { search: AgentsSearchParams }) {
  const { preset, from, to } = agentsRange(search);
  return (
    <WindowControl filters={{ environments: [], environment: null, range: { preset, from, to } }} />
  );
}

/** The Agents or Workflows list under its header, or the notice without a database. */
export async function SystemsListBody({
  projectId,
  search,
  workflows,
}: {
  projectId: string;
  search: AgentsSearchParams;
  workflows: boolean;
}) {
  const props = await readAgentsList(projectId, search, workflows);
  if (!props)
    return (
      <DatabaseUnavailableNotice>
        Systems become available once setup finishes.
      </DatabaseUnavailableNotice>
    );
  return <AgentsBody {...props} />;
}

export type AgentsListProps = AgentsViewProps;

/**
 * The Agents or Workflows list, read once per request (React `cache`): a page that draws its
 * header first reads it in the header's Suspense and in the body. Null without a database.
 */
export const readAgentsList = cache(
  async (
    projectId: string,
    search: AgentsSearchParams,
    workflows: boolean,
  ): Promise<AgentsListProps | null> => {
    if (!(await dbConfigured())) return null;
    return loadAgentsList(projectId, search, workflows);
  },
);

async function loadAgentsList(
  projectId: string,
  search: AgentsSearchParams,
  workflows: boolean,
): Promise<AgentsListProps> {
  const context = await resolveAgentsPageContext(projectId, search);
  const { project, organization, range, environment, window, query, showHidden, canEdit } = context;
  const readHidden = canEdit;

  const loaded = await loadOrFallback<Loaded>({
    operation: "agents_list",
    distinctId: `project:${project.id}`,
    fallback: null,
    load: () =>
      withStatementTimeout(
        async (db) => {
          const store = createAgentStore(db);
          // One after another: the transaction's connection runs one query at a time.
          const { merges } = overrideView(await store.listOverrides(project.id));
          const activity = await store.readActivity(project.id, window, { showHidden: readHidden });
          const mcpServers = await countAgentMcpServers(project.id, window, merges, db);
          return { ...activity, mcpServers };
        },
        { operation: "agents_list" },
      ),
  });
  const { shown, hiddenCount } = listRows(
    loaded?.agents ?? [],
    workflows ? "workflows" : "agents",
    showHidden,
  );
  const shownKeys = new Set(shown.map((row) => row.key));

  await afterOutsideSupportSession(() =>
    trackProductEvent(
      "agents_viewed",
      { externalId: context.externalId, orgId: organization.id, projectId: project.id },
      {
        view: "list",
        agents: shown.length,
        handoffs: loaded?.handoffs.length ?? 0,
        environment_filtered: environment !== null,
      },
    ),
  );

  const days = windowDays(window);
  return {
    workflows,
    now: new Date().toISOString(),
    agents: loaded
      ? shown.map((row) => ({
          ...row,
          firstSeenAt: row.firstSeenAt.toISOString(),
          lastSeenAt: row.lastSeenAt.toISOString(),
          href: agentHref(project.id, row.key, { ...query, workflow: row.workflow }),
          daily: loaded.dailyRuns.get(row.key) ?? new Array(days).fill(0),
          mcpServers: loaded.mcpServers.get(row.key) ?? 0,
        }))
      : null,
    handoffs: (loaded?.handoffs ?? []).filter(
      (edge) => shownKeys.has(edge.from) && shownKeys.has(edge.to),
    ),
    hiddenCount,
    canEdit,
    showHidden,
    filters: {
      environments: loaded?.environments ?? [],
      environment,
      range: { preset: range.preset, from: range.from, to: range.to },
    },
  };
}
