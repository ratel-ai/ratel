import { projectRoot } from "./navigation";

/**
 * Page breadcrumbs that follow the rail's groups (`./navigation`): a page inside a group starts
 * with the group, and a detail page with the path to it. One helper per path, used by the page and
 * by its skeleton, so the two cannot drift and the header does not move when the page lands.
 * Without a project id (a skeleton, before the page knows it) a crumb carries its label alone and
 * `PageHeader` draws it as plain text.
 */
export type NavCrumb = { label: string; href?: string };

function crumb(label: string, projectId: string | undefined, path: string): NavCrumb {
  return projectId ? { label, href: `${projectRoot(projectId)}${path}` } : { label };
}

/** Improvements: the group Fixes, Quality and Adaptive ranking sit in. */
export function improvementsCrumbs(projectId?: string): NavCrumb[] {
  return [crumb("Improvements", projectId, "/improvement")];
}

/** Improvements / Fixes: above a fix and what hangs off it. */
export function fixesCrumbs(projectId?: string): NavCrumb[] {
  return [...improvementsCrumbs(projectId), crumb("Fixes", projectId, "/improvement/fixes")];
}

/** Intents: above All intents, Flows and Map. */
export function intentsCrumbs(projectId?: string): NavCrumb[] {
  return [crumb("Intents", projectId, "/intents")];
}

/** Agent health: above Self-corrections and the Agent health Tasks pages. */
export function agentHealthCrumbs(projectId?: string): NavCrumb[] {
  return [crumb("Agent health", projectId, "/health")];
}

/** Catalog: above Tools, Skills and Test a search. */
export function catalogCrumbs(projectId?: string): NavCrumb[] {
  return [crumb("Catalog", projectId, "/catalogs")];
}

/** Traces: above a trace, a turn, Compare. */
export function tracesCrumbs(projectId?: string): NavCrumb[] {
  return [crumb("Traces", projectId, "/traces")];
}

/** Dashboards: above one dashboard and the templates. */
export function dashboardsCrumbs(projectId?: string): NavCrumb[] {
  return [crumb("Dashboards", projectId, "/dashboards")];
}

/** Alerts: above one alert and a new one. */
export function alertsCrumbs(projectId?: string): NavCrumb[] {
  return [crumb("Alerts", projectId, "/alerts")];
}

/** Evals: above an eval, its runs and their trials. */
export function evalsCrumbs(projectId?: string): NavCrumb[] {
  return [crumb("Evals", projectId, "/evals")];
}

/** Datasets: above a dataset. */
export function datasetsCrumbs(projectId?: string): NavCrumb[] {
  return [crumb("Datasets", projectId, "/datasets")];
}
