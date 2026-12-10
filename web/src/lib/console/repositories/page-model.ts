/**
 * Pure logic of Settings > Repositories (two panes): which left item is open, the status line of
 * an agent scan, the tool counts and when the page offers the first simulated agent build.
 */

/** What the right pane shows: one repository, the step that links repositories, or the GitHub connection. */
export type RepositoriesPane =
  | { kind: "repository"; repositoryId: number }
  | { kind: "link" }
  | { kind: "connection" };

/** Query keys of the selected pane, so a reload or a shared link opens the same view. */
export const PANE_PARAMS = { repository: "repo", view: "view" } as const;

/**
 * The pane from the URL: `?view=connection`, `?view=link` while a repository is left to link,
 * `?repo=<id>` of a linked repository, else the first linked repository, else the link step while
 * GitHub is connected and a repository can be linked, else the connection.
 */
export function selectedPane(
  search: { repo?: string | readonly string[]; view?: string | readonly string[] },
  linked: readonly number[],
  available: readonly number[] = [],
): RepositoriesPane {
  const first = (value: string | readonly string[] | undefined) =>
    typeof value === "string" ? value : value?.[0];
  const view = first(search.view);
  if (view === "connection") return { kind: "connection" };
  if (view === "link" && available.length > 0) return { kind: "link" };
  const id = Number(first(search.repo));
  if (Number.isSafeInteger(id) && linked.includes(id))
    return { kind: "repository", repositoryId: id };
  const head = linked[0];
  if (head !== undefined) return { kind: "repository", repositoryId: head };
  return available.length > 0 ? { kind: "link" } : { kind: "connection" };
}

/** The query string that opens a pane. */
export function paneQuery(pane: RepositoriesPane): string {
  if (pane.kind === "repository") return `?${PANE_PARAMS.repository}=${pane.repositoryId}`;
  return `?${PANE_PARAMS.view}=${pane.kind}`;
}

/** "2 agents found at 76e27c1": the agents of one repository and the newest commit read. */
export function agentsFoundLine(
  agents: readonly { detectedAtSha: string; detectedAt: string }[],
): string {
  if (agents.length === 0) {
    return "No agents found yet. Ratel reads the code after a link: reload in a minute or two.";
  }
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
