import {
  type GithubEventFilter,
  type GithubEventView,
  MAX_EVENT_LIMIT,
} from "@/lib/views/repositories";

/**
 * "Changes before this alert": the pushes, merged pull requests and deployments of the project's
 * linked repositories in the hour before the alert fired, read through `listGithubEvents` (behind
 * `githubRepositories`; the page asks only with the flag on).
 */

export type AlertChange = {
  id: string;
  kind: "push" | "merge" | "deployment";
  /** `owner/name`, when the event recorded it. */
  repository: string | null;
  sha: string | null;
  branch: string | null;
  pullRequest: number | null;
  actor: string | null;
  environment: string | null;
  /** A deployment's state (`success`, `failure`, `error`). */
  conclusion: string | null;
  /** The push's head message or the pull request's title. */
  title: string | null;
  occurredAt: string;
  /** The commit or the pull request on GitHub, when the repository is known. */
  href: string | null;
};

/** How far before the firing the list looks. */
export const CHANGES_WINDOW_MINUTES = 60;

/** The states of a deployment that end it; a pending one is not a change yet. */
const FINISHED_DEPLOYMENT = new Set(["success", "failure", "error"]);

/** The time the alert fired last: its newest change to `alerting`, or null when it never did. */
export function lastFiredAt(
  events: readonly { toState: string; at: Date | string }[],
): Date | null {
  let newest: Date | null = null;
  for (const event of events) {
    if (event.toState !== "alerting") continue;
    const at = new Date(event.at);
    if (!newest || at > newest) newest = at;
  }
  return newest;
}

/** The changes of the hour before `firedAt`, the newest first. */
export async function changesBeforeAlert(
  projectId: string,
  firedAt: Date,
  list: (projectId: string, filter: GithubEventFilter) => Promise<GithubEventView[]>,
): Promise<AlertChange[]> {
  const events = await list(projectId, {
    types: ["push", "pull_request", "deployment_status"],
    since: new Date(firedAt.getTime() - CHANGES_WINDOW_MINUTES * 60_000),
    until: firedAt,
    // The filter below drops pull request actions and pending deployments: read all it may keep.
    limit: MAX_EVENT_LIMIT,
  });
  return alertChanges(events);
}

/** Keeps the pushes of a commit, the merged pull requests and the finished deployments. */
export function alertChanges(events: readonly GithubEventView[]): AlertChange[] {
  const changes: AlertChange[] = [];
  for (const event of events) {
    const kind = kindOf(event);
    if (!kind) continue;
    const repository =
      typeof event.summary.repository === "string" ? event.summary.repository : null;
    changes.push({
      id: event.id,
      kind,
      repository,
      sha: event.sha,
      branch: event.branch,
      pullRequest: event.pullRequest,
      actor: event.actorLogin,
      environment: event.environment,
      conclusion: kind === "deployment" ? event.conclusion : null,
      title: titleOf(event),
      occurredAt: event.occurredAt,
      href: hrefOf(kind, repository, event),
    });
  }
  return changes.sort((a, b) => b.occurredAt.localeCompare(a.occurredAt));
}

function kindOf(event: GithubEventView): AlertChange["kind"] | null {
  if (event.type === "push") return event.sha && event.branch ? "push" : null;
  if (event.type === "pull_request") return event.conclusion === "merged" ? "merge" : null;
  if (event.type === "deployment_status")
    return event.conclusion && FINISHED_DEPLOYMENT.has(event.conclusion) ? "deployment" : null;
  return null;
}

function titleOf(event: GithubEventView): string | null {
  const title = event.type === "push" ? event.summary.headMessage : event.summary.title;
  return typeof title === "string" ? title : null;
}

function hrefOf(
  kind: AlertChange["kind"],
  repository: string | null,
  event: GithubEventView,
): string | null {
  if (!repository) return null;
  const base = `https://github.com/${repository}`;
  if (kind === "merge" && event.pullRequest !== null) return `${base}/pull/${event.pullRequest}`;
  return event.sha ? `${base}/commit/${event.sha}` : null;
}
