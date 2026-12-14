import { Suspense } from "react";
import { EntityListSkeleton } from "@/components/console/agents/AgentsSkeletons";
import { SystemsView } from "@/components/console/agents/SystemsView";
import { DatabaseUnavailable } from "@/components/console/shell/DatabaseUnavailable";
import { dbConfigured } from "@/lib/platform/db/request";
import { withStatementTimeout } from "@/lib/platform/db/statement-timeout";
import { loadOrFallback } from "@/lib/platform/resilient-read";
import { createAgentStore } from "@/lib/views/agents/activity-source";
import { systemRows } from "@/lib/views/agents/systems";
import { listMcpServers } from "@/lib/views/mcp-servers/queries";
import { resolveAgentsPageContext } from "../agents/context";
import type { AgentsPageProps } from "../agents/list";

export const metadata = { title: "All Systems" };
export default function SystemsPage(props: AgentsPageProps) {
  return (
    <Suspense fallback={<EntityListSkeleton title={metadata.title} />}>
      <Systems {...props} />
    </Suspense>
  );
}
async function Systems({ params, searchParams }: AgentsPageProps) {
  if (!(await dbConfigured()))
    return (
      <DatabaseUnavailable title={metadata.title}>
        Systems appear once setup finishes.
      </DatabaseUnavailable>
    );
  const { project, window, query, range, environment } = await resolveAgentsPageContext(
    (await params).projectId,
    await searchParams,
  );
  const projectId = project.id;
  const data = await loadOrFallback({
    operation: "systems_list",
    distinctId: `project:${projectId}`,
    fallback: null,
    load: () =>
      withStatementTimeout(
        async (db) => {
          const agents = await createAgentStore(db).readActivity(projectId, window);
          const mcp = await listMcpServers(projectId, window, db);
          return {
            environments: [...new Set([...agents.environments, ...mcp.environments])].sort(),
            rows: systemRows(projectId, agents.agents, mcp.servers, query),
          };
        },
        { operation: "systems_list" },
      ),
  });
  return (
    <SystemsView
      rows={data?.rows ?? null}
      filters={{
        environments: data?.environments ?? [],
        environment,
        range: { preset: range.preset, from: range.from, to: range.to },
      }}
    />
  );
}
