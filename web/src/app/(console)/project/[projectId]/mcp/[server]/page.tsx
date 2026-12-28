import { Page, PageBody } from "@ratel/design-system/page-header";
import { Skeleton, TextPlaceholder } from "@ratel/design-system/states";
import { cache, Suspense } from "react";
import type { EntityFilterState } from "@/components/console/agents/EntityParts";
import {
  McpServerActions,
  type McpServerDetailModel,
  McpServerDetailView,
  McpServerTitle,
} from "@/components/console/mcp-servers/McpServerDetailView";
import { McpServerSkeleton } from "@/components/console/mcp-servers/McpServersSkeletons";
import { ConsoleHeader } from "@/components/console/shell/ConsoleHeader";
import { DatabaseUnavailableNotice } from "@/components/console/shell/DatabaseUnavailable";
import { mcpServersCrumbs } from "@/lib/console/crumbs";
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
import type { AgentHandoff } from "@/lib/views/agents/domain/types";
import { agentHref, traceStepHref } from "@/lib/views/agents/paths";
import {
  MCP_ROLE_PARAM,
  mcpServerCatalogHref,
  mcpServerHref,
  mcpServerTracesHref,
  parseMcpRole,
  parseMcpServerKey,
} from "@/lib/views/mcp-servers/paths";
import {
  getMcpServer,
  listMcpEnvironments,
  type McpServerDetail,
} from "@/lib/views/mcp-servers/queries";
import {
  getMcpServerDetailExtras,
  type McpServerDetailExtras,
} from "@/lib/views/project-entities/queries";
import { sourceViewHrefs } from "@/lib/views/sources/param";
import { type McpSearchParams, resolveMcpPageContext } from "../context";

export const metadata = { title: "MCP server" };

type Loaded = {
  detail: McpServerDetail | null;
  extras: McpServerDetailExtras | null;
  environments: string[];
  overrides: AgentOverride[];
  handoffs: AgentHandoff[];
} | null;

type McpServerPageProps = {
  params: Promise<{ projectId: string; server: string }>;
  searchParams: Promise<McpSearchParams>;
};

/** The server the address names: the project, the URL segment and the query (one object). */
type At = { projectId: string; segment: string; search: McpSearchParams };

/**
 * One MCP server (RC-777): the key is the URL segment, the side `?role=`. The approved RP-25
 * design adds the p50 (or the sample size), each tool's top error and callers, the calling
 * agents' roles and the recent errors. Upstream's Clients link is not here: this edition has no
 * Clients page.
 *
 * Synchronous: the header draws at once (the crumb to MCP servers); the server's name and the
 * actions wait on the read in small Suspense boundaries, the body in its own, and the server is
 * read once (`readMcpServer`).
 */
export default function McpServerPage({ params, searchParams }: McpServerPageProps) {
  const at = Promise.all([params, searchParams]).then(
    ([{ projectId, server }, search]): At => ({ projectId, segment: server, search }),
  );
  return (
    <Page>
      <ConsoleHeader
        crumbs={mcpServersCrumbs()}
        title={
          <Suspense fallback={<TextPlaceholder className="w-56" />}>
            {at.then((ids) => (
              <ServerTitle {...ids} />
            ))}
          </Suspense>
        }
        actions={
          <Suspense fallback={<Skeleton className="h-7 w-32" />}>
            {at.then((ids) => (
              <ServerActions {...ids} />
            ))}
          </Suspense>
        }
      />
      <Suspense fallback={<McpServerSkeleton />}>
        {at.then((ids) => (
          <ServerBody {...ids} />
        ))}
      </Suspense>
    </Page>
  );
}

async function ServerTitle(at: At) {
  const read = await readMcpServer(at.projectId, at.segment, at.search);
  if (!read) return "MCP server";
  return <McpServerTitle title={read.title} detail={read.model} />;
}

async function ServerActions(at: At) {
  const read = await readMcpServer(at.projectId, at.segment, at.search);
  if (!read) return null;
  return (
    <McpServerActions detail={read.model} filters={read.filters} sourceViews={read.sourceViews} />
  );
}

async function ServerBody(at: At) {
  const read = await readMcpServer(at.projectId, at.segment, at.search);
  if (!read)
    return (
      <PageBody>
        <DatabaseUnavailableNotice>
          MCP servers become available once setup finishes.
        </DatabaseUnavailableNotice>
      </PageBody>
    );
  await afterOutsideSupportSession(() =>
    trackProductEvent(
      "mcp_servers_viewed",
      {
        externalId: read.context.externalId,
        orgId: read.context.organization.id,
        projectId: read.context.project.id,
      },
      {
        view: "detail",
        servers: read.model?.roles.length ?? 0,
        environment_filtered: read.context.environment !== null,
      },
    ),
  );
  return (
    <McpServerDetailView now={new Date().toISOString()} detail={read.model} failed={read.failed} />
  );
}

/**
 * The server's page, once per request (React `cache`): the header's name and actions and the body
 * read it. Null without a database. `search` is the page's query, the same object for each part.
 */
const readMcpServer = cache(async (projectId: string, segment: string, search: McpSearchParams) => {
  if (!(await dbConfigured())) return null;
  return loadMcpServer(projectId, segment, search);
});

async function loadMcpServer(projectId: string, segment: string, search: McpSearchParams) {
  const context = await resolveMcpPageContext(projectId, search);
  const { project, range, environment, window, query } = context;
  const key = parseMcpServerKey(segment);
  const role = parseMcpRole(search[MCP_ROLE_PARAM]);

  const loaded = await loadOrFallback<Loaded>({
    operation: "mcp_server_detail",
    distinctId: `project:${project.id}`,
    fallback: null,
    load: () =>
      withStatementTimeout(
        async (db) => {
          const store = createDrizzleAgentStore(db);
          const [detail, environments, overrides, handoffs] = await Promise.all([
            getMcpServer(project.id, { key, ...(role ? { role } : {}) }, window, db),
            listMcpEnvironments(project.id, window, db),
            // RC-776: the calling agents show their override names and merges.
            store.listOverrides(project.id),
            store.listHandoffs(project.id, window, { showHidden: true }),
          ]);
          const extras = detail
            ? await getMcpServerDetailExtras(
                project.id,
                { key: detail.server.key, role: detail.server.role },
                window,
                db,
              )
            : null;
          return { detail, extras, environments, overrides, handoffs };
        },
        { operation: "mcp_server_detail" },
      ),
  });
  const detail = loaded?.detail ?? null;
  const extras = loaded?.extras ?? null;

  const view = overrideView(loaded?.overrides ?? []);
  const canonical = (agent: string) => canonicalKey(view, agent);
  const nameOf = (agent: string) => displayNameOf(view, canonical(agent));
  const handoffs = loaded?.handoffs ?? [];
  const roleOf = (agent: string) =>
    handoffs.some((edge) => edge.to === agent)
      ? ("sub-agent" as const)
      : handoffs.some((edge) => edge.from === agent)
        ? ("entry" as const)
        : null;
  const callingAgents = new Map<string | null, number>();
  for (const row of detail?.agents ?? []) {
    const agent = row.agent === null ? null : canonical(row.agent);
    callingAgents.set(agent, (callingAgents.get(agent) ?? 0) + row.calls);
  }
  const traces = mcpServerTracesHref(project.id, key, query);

  const model: McpServerDetailModel | null = detail
    ? {
        server: {
          ...detail.server,
          p50Ms: extras?.p50Ms ?? 0,
          firstSeenAt: detail.server.firstSeenAt.toISOString(),
          lastSeenAt: detail.server.lastSeenAt.toISOString(),
        },
        roles: detail.roles.map((each) => ({
          role: each,
          href: mcpServerHref(project.id, key, { ...query, role: each }),
        })),
        tools: detail.tools
          .map((tool) => {
            const found = extras?.tools.get(tool.tool);
            return {
              ...tool,
              topError: found?.topError ?? null,
              callers: [...new Set((found?.callers ?? []).map(nameOf))],
            };
          })
          .sort((a, b) => b.errors - a.errors || b.calls - a.calls || a.tool.localeCompare(b.tool)),
        agents: [...callingAgents]
          .sort((a, b) => b[1] - a[1])
          .map(([agent, calls]) => ({
            name: agent === null ? "No agent named" : displayNameOf(view, agent),
            calls,
            role: agent === null ? null : roleOf(agent),
            href: agent === null ? null : agentHref(project.id, agent, query),
          })),
        callers: detail.callers.map((caller) => ({
          name: caller.client ?? "No client named",
          calls: caller.calls,
        })),
        recentErrors: (extras?.recent ?? []).map((error) => ({
          tool: error.tool,
          message: error.message,
          agent: error.agent === null ? null : nameOf(error.agent),
          at: error.at.toISOString(),
          traceId: error.traceId,
          href: traceStepHref(project.id, error.traceId, error.spanId),
        })),
        links: {
          traces,
          failures: `${traces}${traces.includes("?") ? "&" : "?"}status=failed`,
          catalog: mcpServerCatalogHref(project.id, key),
        },
      }
    : null;

  const filters: EntityFilterState = {
    environments: loaded?.environments ?? [],
    environment,
    range: { preset: range.preset, from: range.from, to: range.to },
  };
  return {
    context,
    title: detail?.server.displayName ?? key,
    sourceViews: sourceViewHrefs(project.id, { mcpServer: key }),
    model,
    failed: loaded === null,
    filters,
  };
}
