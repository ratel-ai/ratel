import { AgentsView } from "@/components/console/agents/AgentsView";
import { DatabaseUnavailable } from "@/components/console/shell/DatabaseUnavailable";
import { dbConfigured } from "@/lib/platform/db/request";
import { withStatementTimeout } from "@/lib/platform/db/statement-timeout";
import { loadOrFallback } from "@/lib/platform/resilient-read";
import { afterOutsideSupportSession } from "@/lib/platform/support-session";
import { trackProductEvent } from "@/lib/platform/telemetry";
import { createAgentStore } from "@/lib/views/agents/activity-source";
import { overrideView } from "@/lib/views/agents/domain/overrides";
import type { AgentActivity } from "@/lib/views/agents/domain/types";
import { agentHref } from "@/lib/views/agents/paths";
import { windowDays } from "@/lib/views/project-entities/days";
import { countAgentMcpServers } from "@/lib/views/project-entities/queries";
import { type AgentsSearchParams, resolveAgentsPageContext } from "./context";

type Loaded = (AgentActivity & { mcpServers: Map<string, number> }) | null;

export type AgentsPageProps = {
  params: Promise<{ projectId: string }>;
  searchParams: Promise<AgentsSearchParams>;
};

export async function AgentsPageContent({
  params,
  searchParams,
  workflows,
}: AgentsPageProps & { workflows: boolean }) {
  const { projectId } = await params;
  if (!(await dbConfigured())) {
    return (
      <DatabaseUnavailable title={workflows ? "Workflows" : "Agents"}>
        Systems become available once setup finishes.
      </DatabaseUnavailable>
    );
  }
  const context = await resolveAgentsPageContext(projectId, await searchParams);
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
  const all = (loaded?.agents ?? []).filter((row) => Boolean(row.workflow) === workflows);
  const shown = showHidden ? all : all.filter((row) => !row.hidden);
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
  return (
    <AgentsView
      workflows={workflows}
      now={new Date().toISOString()}
      agents={
        loaded
          ? shown.map((row) => ({
              ...row,
              firstSeenAt: row.firstSeenAt.toISOString(),
              lastSeenAt: row.lastSeenAt.toISOString(),
              href: agentHref(project.id, row.key, { ...query, workflow: row.workflow }),
              daily: loaded.dailyRuns.get(row.key) ?? new Array(days).fill(0),
              mcpServers: loaded.mcpServers.get(row.key) ?? 0,
            }))
          : null
      }
      handoffs={(loaded?.handoffs ?? []).filter(
        (edge) => shownKeys.has(edge.from) && shownKeys.has(edge.to),
      )}
      hiddenCount={all.filter((row) => row.hidden).length}
      canEdit={canEdit}
      showHidden={showHidden}
      filters={{
        environments: loaded?.environments ?? [],
        environment,
        range: { preset: range.preset, from: range.from, to: range.to },
      }}
    />
  );
}
