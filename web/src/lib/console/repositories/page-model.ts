/**
 * Pure logic of Settings > Repositories (two panes): which left item is open, the status line of
 * an agent scan, the tool counts and when the page offers the first simulated agent build.
 */

/** What the right pane shows: one repository, or the GitHub connection. */
export type RepositoriesPane =
  | { kind: "repository"; repositoryId: number }
  | { kind: "connection" };

/** Query keys of the selected pane, so a reload or a shared link opens the same view. */
export const PANE_PARAMS = { repository: "repo", view: "view" } as const;

/**
 * The pane from the URL: `?repo=<id>` of a linked repository, `?view=connection`, else the first
 * linked repository, else the connection.
 */
export function selectedPane(
  search: { repo?: string | readonly string[]; view?: string | readonly string[] },
  linked: readonly number[],
): RepositoriesPane {
  const first = (value: string | readonly string[] | undefined) =>
    typeof value === "string" ? value : value?.[0];
  if (first(search.view) === "connection") return { kind: "connection" };
  const id = Number(first(search.repo));
  if (Number.isSafeInteger(id) && linked.includes(id))
    return { kind: "repository", repositoryId: id };
  const head = linked[0];
  return head === undefined ? { kind: "connection" } : { kind: "repository", repositoryId: head };
}

/** The query string that opens a pane. */
export function paneQuery(pane: RepositoriesPane): string {
  return pane.kind === "connection"
    ? `?${PANE_PARAMS.view}=connection`
    : `?${PANE_PARAMS.repository}=${pane.repositoryId}`;
}

/** "2 agents found at 76e27c1": the agents of one repository and the newest commit read. */
export function agentsFoundLine(
  agents: readonly { detectedAtSha: string; detectedAt: string }[],
): string {
  if (agents.length === 0) return "No agents found yet.";
  const newest = [...agents].sort((a, b) => b.detectedAt.localeCompare(a.detectedAt))[0];
  return `${plural(agents.length, "agent")} found at ${newest?.detectedAtSha.slice(0, 7)}.`;
}

/** "3 tools · 1 MCP server · 1 provider": the tools of a code agent by kind, or null for none. */
export function toolCountsLabel(tools: readonly { kind: string }[]): string | null {
  const count = (kind: string) => tools.filter((tool) => tool.kind === kind).length;
  const parts = [
    [count("tool"), "tool"],
    [count("mcp"), "MCP server"],
    [count("client"), "provider"],
  ] as const;
  const shown = parts.filter(([n]) => n > 0).map(([n, noun]) => plural(n, noun));
  return shown.length > 0 ? shown.join(" · ") : null;
}

/**
 * Whether to offer `Build your first simulated agent`: a repository is linked, and no agent has a
 * build or a sandbox yet.
 */
export function offerFirstBuild(input: {
  linkedRepositories: number;
  simulatedAgents: readonly { latest: unknown; active: unknown }[];
}): boolean {
  return (
    input.linkedRepositories > 0 &&
    input.simulatedAgents.every((agent) => agent.latest === null && agent.active === null)
  );
}

/** `n` and the noun, plural when `n` is not 1. */
export function plural(n: number, noun: string): string {
  return `${n} ${noun}${n === 1 ? "" : "s"}`;
}
