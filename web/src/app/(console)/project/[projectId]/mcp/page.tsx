import { Page, PageBody } from "@ratel/design-system/page-header";
import { Skeleton } from "@ratel/design-system/states";
import { Suspense } from "react";
import { WindowControl } from "@/components/console/agents/EntityFilters";
import { McpServersSkeleton } from "@/components/console/mcp-servers/McpServersSkeletons";
import { McpServersView } from "@/components/console/mcp-servers/McpServersView";
import { ConsoleHeader } from "@/components/console/shell/ConsoleHeader";
import { DatabaseUnavailableNotice } from "@/components/console/shell/DatabaseUnavailable";
import { dbConfigured } from "@/lib/platform/db/request";
import { withStatementTimeout } from "@/lib/platform/db/statement-timeout";
import { loadOrFallback } from "@/lib/platform/resilient-read";
import { afterOutsideSupportSession } from "@/lib/platform/support-session";
import { trackProductEvent } from "@/lib/platform/telemetry";
import { createDrizzleAgentStore } from "@/lib/views/agents/adapters/drizzle-store";
import {
  type AgentOverride,
  canonicalKey,
  displayNameOf,
  overrideView,
} from "@/lib/views/agents/domain/overrides";
import { mcpServerHref } from "@/lib/views/mcp-servers/paths";
import { listMcpServers, type McpServerList } from "@/lib/views/mcp-servers/queries";
import { windowDays } from "@/lib/views/project-entities/days";
import {
  listMcpServerExtras,
  type McpServerExtras,
  mcpServerId,
} from "@/lib/views/project-entities/queries";
import { type McpSearchParams, mcpWindowOf, resolveMcpPageContext } from "./context";

export const metadata = { title: "MCP servers" };

type Loaded = {
  list: McpServerList;
  extras: Map<string, McpServerExtras>;
  overrides: AgentOverride[];
} | null;

type McpServersPageProps = {
  params: Promise<{ projectId: string }>;
  searchParams: Promise<McpSearchParams>;
};

/**
 * The project's MCP servers (RC-777), in the approved RP-25 design:
 * each server side with its calls per day, tools, calling agents (by their override names) and
 * last error.
 *
 * Synchronous: the header draws at once, its window control from the address in a small
 * Suspense, the list in its own.
 */
export default function McpServersPage({ params, searchParams }: McpServersPageProps) {
  return (
    <Page>
      <ConsoleHeader
        title="MCP servers"
        actions={
          <Suspense fallback={<Skeleton className="h-7 w-32" />}>
            {searchParams.then((search) => (
              <McpWindowControl search={search} />
            ))}
          </Suspense>
        }
      />
      <Suspense fallback={<McpServersSkeleton />}>
        {Promise.all([params, searchParams]).then(([{ projectId }, search]) => (
          <McpServersBody projectId={projectId} search={search} />
        ))}
      </Suspense>
    </Page>
  );
}

function McpWindowControl({ search }: { search: McpSearchParams }) {
  const { range, environment } = mcpWindowOf(search);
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

async function McpServersBody({
  projectId,
  search,
}: {
  projectId: string;
  search: McpSearchParams;
}) {
  if (!(await dbConfigured())) {
    return (
      <PageBody>
        <DatabaseUnavailableNotice>
          MCP servers become available once setup finishes.
        </DatabaseUnavailableNotice>
      </PageBody>
    );
  }
  const context = await resolveMcpPageContext(projectId, search);
  const { project, organization, range, environment, window, query } = context;

  const loaded = await loadOrFallback<Loaded>({
    operation: "mcp_servers_list",
    distinctId: `project:${project.id}`,
    fallback: null,
    load: () =>
      withStatementTimeout(
        async (db) => {
          const [list, extras, overrides] = await Promise.all([
            listMcpServers(project.id, window, db),
            listMcpServerExtras(project.id, window, db),
            createDrizzleAgentStore(db).listOverrides(project.id),
          ]);
          return { list, extras, overrides };
        },
        { operation: "mcp_servers_list" },
      ),
  });

  await afterOutsideSupportSession(() =>
    trackProductEvent(
      "mcp_servers_viewed",
      { externalId: context.externalId, orgId: organization.id, projectId: project.id },
      {
        view: "list",
        servers: loaded?.list.servers.length ?? 0,
        environment_filtered: environment !== null,
      },
    ),
  );

  const view = overrideView(loaded?.overrides ?? []);
  const agentName = (key: string) => displayNameOf(view, canonicalKey(view, key));
  const days = windowDays(window);
  return (
    <McpServersView
      now={new Date().toISOString()}
      servers={
        loaded
          ? loaded.list.servers.map((row) => {
              const extras = loaded.extras.get(mcpServerId(row.key, row.role));
              return {
                ...row,
                firstSeenAt: row.firstSeenAt.toISOString(),
                lastSeenAt: row.lastSeenAt.toISOString(),
                href: mcpServerHref(project.id, row.key, { ...query, role: row.role }),
                daily: extras?.daily ?? new Array(days).fill(0),
                tools: extras?.tools ?? [],
                agents: [...new Set((extras?.agents ?? []).map(agentName))],
                lastError: extras?.lastError ?? null,
              };
            })
          : null
      }
      filters={{
        environments: loaded?.list.environments ?? [],
        environment,
        range: { preset: range.preset, from: range.from, to: range.to },
      }}
    />
  );
}
