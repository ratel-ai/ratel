import type { ReactNode } from "react";
import { projectRoot } from "./navigation";

/**
 * Page breadcrumbs that follow the rail's groups (`./navigation`): a page inside a group starts
 * with the group, and a detail page with the path to it. One helper per path, used by the page and
 * by its skeleton, so the two cannot drift and the header does not move when the page lands.
 * Without a project id a crumb carries its label and its path in the project: `ConsoleHeader`
 * links it from the address the shell has (`resolveCrumbs`), so a page draws its crumbs before it
 * reads anything; `PageHeader` alone draws it as plain text. A crumb whose words or address are
 * data (an eval's name above its run) carries a label that is its own small Suspense, a
 * `CrumbLink` once it lands.
 */
export type NavCrumb = {
  label: ReactNode;
  href?: string;
  /** The page's path under its project ("/alerts"), for a crumb drawn before the page knows it. */
  path?: string;
  /**
   * A crumb back to a list: the link carries the address's query (its window and filters), less
   * these keys, the page's own ("span", "tab").
   */
  carrySearch?: { without: readonly string[] };
};

/** One crumb to a page of the project: linked with the project id, else carrying its path. */
export function projectCrumb(label: string, projectId: string | undefined, path: string): NavCrumb {
  return projectId ? { label, href: `${projectRoot(projectId)}${path}` } : { label, path };
}

const crumb = projectCrumb;

/**
 * The crumbs with a link: a crumb that names its path in the project links into the reader's
 * project. Without a project (outside the shell) it stays plain text, as before.
 */
export function resolveCrumbs(
  crumbs: readonly NavCrumb[],
  projectId: string | undefined,
  search = "",
): { label: ReactNode; href?: string }[] {
  return crumbs.map(({ label, href, path, carrySearch }) => {
    if (href) return { label, href };
    if (path && projectId)
      return {
        label,
        href: `${projectRoot(projectId)}${path}${carrySearch ? carried(search, carrySearch.without) : ""}`,
      };
    return { label };
  });
}

function carried(search: string, without: readonly string[]): string {
  const query = new URLSearchParams(search.replace(/^\?/, ""));
  for (const key of without) query.delete(key);
  const text = query.toString();
  return text ? `?${text}` : "";
}

/**
 * Improvements: above Need you, Shipped, a fix and what hangs off it. Above one fix, `fixHref`
 * opens that fix in the list while it is still open.
 */
export function fixesCrumbs(projectId?: string, fixHref?: string | null): NavCrumb[] {
  const group = crumb("Improvements", projectId, "/improvement/fixes");
  return [fixHref && projectId ? { ...group, href: fixHref } : group];
}

/** One harness run: above it, Harness and its group. */
export function harnessCrumbs(projectId?: string): NavCrumb[] {
  return [...fixesCrumbs(projectId), crumb("Harness", projectId, "/improvement/harness")];
}

/** Insights: above Self-corrections, Hallucinations and Sentiment; the group opens on Tasks. */
export function insightsCrumbs(projectId?: string): NavCrumb[] {
  return [crumb("Insights", projectId, "/tasks")];
}

/** Intents: above All intents, Flows and Map. */
export function intentsCrumbs(projectId?: string): NavCrumb[] {
  return [crumb("Intents", projectId, "/intents")];
}

/** Agent health: above Self-corrections and the Agent health Tasks pages. */
export function agentHealthCrumbs(projectId?: string): NavCrumb[] {
  return [crumb("Agent Health", projectId, "/health")];
}

/** Context: above prompts, tools, skills and models. */
export function catalogCrumbs(projectId?: string): NavCrumb[] {
  return [crumb("Context", projectId, "/catalogs")];
}

/**
 * Agents: above one agent, back to the list on the agent's window and environment (the detail's
 * query is the list's).
 */
export function agentsCrumbs(projectId?: string): NavCrumb[] {
  return [{ ...crumb("Agents", projectId, "/agents"), carrySearch: { without: [] } }];
}

/** Workflows: above one workflow, back to the list on its window and environment. */
export function workflowsCrumbs(projectId?: string): NavCrumb[] {
  return [{ ...crumb("Workflows", projectId, "/workflows"), carrySearch: { without: [] } }];
}

/** MCP servers: above one server, back to the list on its window and environment; its role stays. */
export function mcpServersCrumbs(projectId?: string): NavCrumb[] {
  return [{ ...crumb("MCP servers", projectId, "/mcp"), carrySearch: { without: ["role"] } }];
}

/** Traces: above a trace, a turn, Compare. */
export function tracesCrumbs(projectId?: string): NavCrumb[] {
  return [crumb("Traces", projectId, "/traces")];
}

/**
 * One trace: back to the Turns list it was opened from (RC-503: Traces opens on Sessions), with
 * the list's window and filters; the trace's own step, tab, peek and pick stay behind.
 */
export function traceListCrumbs(): NavCrumb[] {
  return [
    {
      label: "Traces",
      path: "/traces/turns",
      carrySearch: { without: ["span", "tab", "peek", "compare", "project"] },
    },
  ];
}

/** Dashboards: above one dashboard and the templates. */
export function dashboardsCrumbs(projectId?: string): NavCrumb[] {
  return [crumb("Dashboards", projectId, "/dashboards")];
}

/** Alerts: above one alert and a new one. */
export function alertsCrumbs(projectId?: string): NavCrumb[] {
  return [crumb("Alerts", projectId, "/alerts")];
}

/** Scorers: above one scorer. */
export function scorersCrumbs(projectId?: string): NavCrumb[] {
  return [crumb("Scorers", projectId, "/scorers")];
}

/** Evals: above an eval, its runs and their trials. */
export function evalsCrumbs(projectId?: string): NavCrumb[] {
  return [crumb("Evals", projectId, "/evals")];
}

/** Datasets: above a dataset. */
export function datasetsCrumbs(projectId?: string): NavCrumb[] {
  return [crumb("Datasets", projectId, "/datasets")];
}

/** Sandboxes: above a sandbox, a build and the wizard that starts one. */
export function sandboxesCrumbs(projectId?: string): NavCrumb[] {
  return [crumb("Sandboxes", projectId, "/sandboxes")];
}

/** Tasks: above a task. */
export function tasksCrumbs(projectId?: string): NavCrumb[] {
  return [crumb("Tasks", projectId, "/tasks")];
}
