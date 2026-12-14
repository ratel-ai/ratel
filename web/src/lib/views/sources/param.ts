import type { TurnSourceFilter } from "@/lib/ledger/types";

/**
 * The source picker's URL parameter (FCI-85): `?source=agent:<key>` or `?source=mcp:<server>`.
 * Health, Tasks and Intents read it, and the links between them carry it, so the choice survives
 * navigation. No parameter, or one that names no source, reads the whole project.
 */

export const SOURCE_PARAM = "source";

const AGENT = "agent:";
const MCP = "mcp:";

/** The pages that read the source, as paths under the project root. */
const SOURCE_PAGES = [/^\/health$/, /^\/tasks(\/|$)/, /^\/intents(\/|$)/];

/** The filter a parameter names; undefined for the whole project. */
export function parseSourceParam(
  value: string | string[] | undefined | null,
): TurnSourceFilter | undefined {
  const first = Array.isArray(value) ? value[0] : value;
  if (!first) return undefined;
  if (first.startsWith(AGENT) && first.length > AGENT.length)
    return { agentKey: first.slice(AGENT.length) };
  if (first.startsWith(MCP) && first.length > MCP.length)
    return { mcpServer: first.slice(MCP.length) };
  return undefined;
}

/** The parameter value of a filter; null for the whole project. */
export function sourceParamOf(source: TurnSourceFilter | undefined): string | null {
  if (source?.agentKey !== undefined) return `${AGENT}${source.agentKey}`;
  if (source?.mcpServer !== undefined) return `${MCP}${source.mcpServer}`;
  return null;
}

/** Whether a console path is one of the pages that read the source. */
export function keepsSource(href: string): boolean {
  const path = href.split("?")[0] ?? "";
  const match = /^\/project\/[^/]+(\/.*)?$/.exec(path);
  const rest = match?.[1] ?? "";
  return SOURCE_PAGES.some((page) => page.test(rest));
}

/** A link with the source added, when it points at a page that reads it. */
export function withSourceParam(href: string, value: string | null): string {
  if (!value || !keepsSource(href)) return href;
  const [path, query = ""] = href.split("?");
  const search = new URLSearchParams(query);
  search.set(SOURCE_PARAM, value);
  return `${path}?${search}`;
}

/**
 * Where a link should go from the current page: with the current page's source when both pages read
 * it, so the choice follows the reader between Health, Tasks and Intents. Otherwise the link itself.
 */
export function carriedHref(href: string, currentPath: string, currentSearch: string): string {
  if (!keepsSource(currentPath)) return href;
  const value = sourceParamOf(
    parseSourceParam(new URLSearchParams(currentSearch).get(SOURCE_PARAM)),
  );
  return withSourceParam(href, value);
}

/** Health, Tasks and Intents for one source: the links an agent's or an MCP server's page shows. */
export function sourceViewHrefs(
  projectId: string,
  source: TurnSourceFilter,
): { health: string; tasks: string; intents: string } {
  const root = `/project/${encodeURIComponent(projectId)}`;
  const value = sourceParamOf(source);
  return {
    health: withSourceParam(`${root}/health`, value),
    tasks: withSourceParam(`${root}/tasks`, value),
    intents: withSourceParam(`${root}/intents`, value),
  };
}
