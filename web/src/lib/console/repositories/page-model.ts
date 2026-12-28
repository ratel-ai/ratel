/**
 * Pure logic of Settings > Repositories (a row of tabs above the content): which tab is open, the status line of
 * an agent scan, the tool counts, the agent key line with why, and when the page offers the
 * first simulated agent build.
 */

import type { CodeAgentView, CodeMcpServerView } from "@/lib/views/repositories";
import type { DetectionStatus } from "@/lib/views/repositories/code-agents/status";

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

/** What the frameworks of the detection are called, for the "found no agent" line. */
const FRAMEWORK_NAMES =
  "the Claude Agent SDK, Anthropic SDK, OpenAI Agents SDK, LangGraph, LangChain, Mastra, CrewAI, Pydantic AI or the Vercel AI SDK";

/**
 * The status line of a repository's agents, from its last detection: busy while Ratel reads the
 * code (the page then refreshes), what it read and found, why it did not read, or a failure.
 * Without a known detection it says what the agents rows say.
 */
export function detectionLine(
  status: DetectionStatus | null,
  agents: readonly { detectedAtSha: string; detectedAt: string }[],
): { text: string; busy: boolean } {
  if (status?.state === "queued" || status?.state === "running") {
    return {
      text: "Finding agents: Ratel is reading the code. This page updates by itself.",
      busy: true,
    };
  }
  if (status?.state === "failed") {
    return { text: "Ratel couldn't read the code. Click Find agents to try again.", busy: false };
  }
  if (status?.state === "skipped") {
    return { text: `Ratel didn't read the code: ${status.reason}.`, busy: false };
  }
  if (status?.state === "done" && agents.length === 0) {
    return {
      text: `Ratel read ${status.sha.slice(0, 7)} and found no agent. It looks for code that imports an agent framework, such as ${FRAMEWORK_NAMES}.`,
      busy: false,
    };
  }
  const problem =
    status?.state === "done" && status.problem
      ? ` Ratel could not read all of it: ${status.problem}.`
      : "";
  return { text: `${agentsFoundLine(agents)}${problem}`, busy: false };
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

/** `a`, `a and b`, `a, b and c`. */
function list(items: readonly string[]): string {
  if (items.length <= 1) return items.join("");
  return `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`;
}

/**
 * The agent key of a code agent and why: the reasons of a scored link (and the sub-agents that
 * follow it), or what stopped a link (a tie, a conflict, too little evidence). A manual link needs
 * no why.
 */
export function agentKeyLine(agent: Pick<CodeAgentView, "link" | "unlinked">): {
  value: string;
  why: string | null;
} {
  const { link, unlinked } = agent;
  if (link?.source === "manual") return { value: `${link.agentKey} (set by you)`, why: null };
  if (link) {
    const pro = link.reasons.filter((reason) => reason.weight > 0).map((reason) => reason.text);
    const con = link.reasons.filter((reason) => reason.weight < 0).map((reason) => reason.text);
    const parts = [
      `Linked to ${link.agentKey}${pro.length > 0 ? `: ${list(pro)}` : ""}.`,
      con.length > 0 ? `Against it: ${list(con)}.` : null,
      link.subAgents.length > 0
        ? `${list(link.subAgents)} ${link.subAgents.length === 1 ? "runs" : "run"} under it and follow its link.`
        : null,
    ];
    return {
      value: `${link.agentKey} (${Math.round(link.confidence * 100)}% sure)`,
      why: parts.filter(Boolean).join(" "),
    };
  }
  if (unlinked) {
    return {
      value: "Not linked",
      why: `Not linked: ${unlinked.text}. Choose its agent key below.`,
    };
  }
  return { value: "Not linked yet", why: null };
}

/**
 * The server key of an MCP server of the code and why: the reasons of a scored link, a person's
 * choice, or what stopped a link.
 */
export function mcpServerLinkLine(server: Pick<CodeMcpServerView, "link" | "unlinked">): {
  value: string;
  why: string | null;
} {
  const { link, unlinked } = server;
  if (link?.source === "manual") {
    return {
      value: link.serverKey === null ? "No link (set by you)" : `${link.serverKey} (set by you)`,
      why: null,
    };
  }
  if (link) {
    return {
      value: `${link.serverKey} (${Math.round(link.confidence * 100)}% sure)`,
      why: `Linked to ${link.serverKey}: ${list(link.reasons.map((reason) => reason.text))}.`,
    };
  }
  if (unlinked) {
    return {
      value: "Not linked",
      why: `Not linked: ${unlinked.text}. Choose its server below.`,
    };
  }
  return { value: "Not linked yet", why: null };
}

/** Why a repository shows no MCP server: not read yet, not readable, or none in the code. */
export function noMcpServersLine(status: DetectionStatus | null): string {
  if (status?.state === "queued" || status?.state === "running") {
    return "Ratel is reading the code.";
  }
  if (status?.state !== "done" || !status.mcpServers) {
    return "Ratel looks for MCP servers on each push to the default branch. Click Find agents to look now.";
  }
  if (status.mcpServers.problem) {
    return `Ratel couldn't look for MCP servers: ${status.mcpServers.problem}.`;
  }
  return `No MCP server at ${status.sha.slice(0, 7)}. Ratel looks for code that builds one with an MCP SDK, FastMCP, Mastra or mcp-handler.`;
}
