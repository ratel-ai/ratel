import { Page, PageBody } from "@ratel/design-system/page-header";
import { Skeleton } from "@ratel/design-system/states";
import { cache, Suspense } from "react";
import { WindowControl } from "@/components/console/agents/EntityFilters";
import { SystemsSkeleton } from "@/components/console/agents/SystemsSkeleton";
import { SystemsView } from "@/components/console/agents/SystemsView";
import { ConsoleHeader } from "@/components/console/shell/ConsoleHeader";
import { DatabaseUnavailableNotice } from "@/components/console/shell/DatabaseUnavailable";
import { dbConfigured } from "@/lib/platform/db/request";
import { withStatementTimeout } from "@/lib/platform/db/statement-timeout";
import { loadOrFallback } from "@/lib/platform/resilient-read";
import { createAgentStore } from "@/lib/views/agents/activity-source";
import { systemRows } from "@/lib/views/agents/systems";
import { listMcpServers } from "@/lib/views/mcp-servers/queries";
import { resolveAgentsPageContext } from "../agents/context";
import type { AgentsPageProps } from "../agents/list";

export const metadata = { title: "All Systems" };

type SystemsQuery = Awaited<AgentsPageProps["searchParams"]>;
type SystemsAddress = { projectId: string; query: SystemsQuery };

/**
 * Every agent and MCP server of the project in one list. Synchronous: the page draws its header
 * (the window control in a small Suspense), then the rows in their own, so a click shows the
 * header before any read.
 */
export default function SystemsPage({ params, searchParams }: AgentsPageProps) {
  const address = Promise.all([params, searchParams]).then(
    ([{ projectId }, query]): SystemsAddress => ({ projectId, query }),
  );
  return (
    <Page>
      <ConsoleHeader
        title={metadata.title}
        actions={
          <Suspense fallback={<Skeleton className="h-7 w-32" />}>
            {address.then((systems) => (
              <SystemsWindow {...systems} />
            ))}
          </Suspense>
        }
      />
      <Suspense fallback={<SystemsSkeleton />}>
        {address.then((systems) => (
          <Systems {...systems} />
        ))}
      </Suspense>
    </Page>
  );
}

/**
 * The page's window and filters, once per request (React `cache`): the header's window control
 * and the rows each ask here. Null without a database.
 */
const readContext = cache(async (projectId: string, queryKey: string) => {
  if (!(await dbConfigured())) return null;
  return resolveAgentsPageContext(projectId, JSON.parse(queryKey) as SystemsQuery);
});

function read({ projectId, query }: SystemsAddress) {
  return readContext(projectId, JSON.stringify(query));
}

async function SystemsWindow(systems: SystemsAddress) {
  const context = await read(systems);
  if (!context) return null;
  const { range, environment } = context;
  return (
    <WindowControl
      filters={{
        environments: [],
        environment,
        range: { preset: range.preset, from: range.from, to: range.to },
      }}
    />
  );
}

async function Systems(systems: SystemsAddress) {
  const context = await read(systems);
  if (!context)
    return (
      <PageBody wide>
        <DatabaseUnavailableNotice>Systems appear once setup finishes.</DatabaseUnavailableNotice>
      </PageBody>
    );
  const { project, window, query, range, environment } = context;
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
