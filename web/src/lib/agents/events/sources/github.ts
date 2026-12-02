import type { CardSeverity } from "@/lib/agents/cards/domain";
import type { getDb } from "@/lib/platform/db/client";
import {
  type GithubEventType,
  type LinkedGithubEvent,
  listLinkedGithubEvents,
  repositoryOrganizationIds,
} from "@/lib/views/repositories";
import type { AgentEventInput, EventSource, EventSubject } from "../types";

/**
 * GitHub as events: one event per stored delivery (`github_events`, written by the webhook) of a
 * repository the project links, in the projects whose organization has `githubRepositories` on.
 * A push is `github.push`, a pull request `github.pull_request`, a deployment
 * `github.deployment`, its status `github.deployment_status`, and a check suite or a workflow run
 * `github.check`. Reviews and releases give no event. The delivery id is the dedupe key.
 */

type Db = ReturnType<typeof getDb>;

export type GithubSourceDeps = {
  /** The organizations, of those given, with `githubRepositories` on. */
  allowed: (organizationIds: string[]) => Promise<string[]>;
};

const TYPE: Partial<Record<GithubEventType, string>> = {
  push: "github.push",
  pull_request: "github.pull_request",
  deployment: "github.deployment",
  deployment_status: "github.deployment_status",
  check_suite: "github.check",
  workflow_run: "github.check",
};

/** The conclusions of a deployment or a check that went wrong. */
const FAILED = new Set(["failure", "error", "timed_out", "action_required", "startup_failure"]);

const defaultDeps: GithubSourceDeps = {
  allowed: (organizationIds) => repositoryOrganizationIds(organizationIds.map((id) => ({ id }))),
};

export function githubEventSource(db: () => Db, deps: GithubSourceDeps = defaultDeps): EventSource {
  return {
    name: "github",
    async collect({ projects, since, now }) {
      if (projects.length === 0) return [];
      const allowed = new Set(
        await deps.allowed([...new Set(projects.map((project) => project.organizationId))]),
      );
      const organizationOf = new Map(
        projects
          .filter((project) => allowed.has(project.organizationId))
          .map((project) => [project.projectId, project.organizationId]),
      );
      if (organizationOf.size === 0) return [];
      const events = await listLinkedGithubEvents(
        [...organizationOf.keys()],
        { after: since, until: now },
        db(),
      );
      return events.flatMap((event) => {
        const type = TYPE[event.type];
        if (!type) return [];
        return [toAgentEvent(event, type, organizationOf.get(event.projectId) ?? "")];
      });
    },
  };
}

function toAgentEvent(
  event: LinkedGithubEvent,
  type: string,
  organizationId: string,
): AgentEventInput {
  return {
    projectId: event.projectId,
    organizationId,
    source: "github",
    type,
    occurredAt: new Date(event.occurredAt),
    subjects: subjectsOf(event),
    payload: {
      deliveryId: event.deliveryId,
      githubType: event.type,
      repositoryId: event.repository.id,
      repository: event.repository.fullName,
      defaultBranch: event.repository.defaultBranch,
      onDefaultBranch: event.branch === event.repository.defaultBranch,
      action: event.action,
      sha: event.sha,
      branch: event.branch,
      pullRequest: event.pullRequest,
      actor: event.actorLogin,
      environment: event.environment,
      conclusion: event.conclusion,
      codeAgentIds: event.codeAgentIds,
      summary: event.summary,
    },
    severity: severityOf(event, type),
    dedupeKey: `github:${event.deliveryId}`,
  };
}

function subjectsOf(event: LinkedGithubEvent): EventSubject[] {
  const subjects: EventSubject[] = [
    { kind: "repository", id: String(event.repository.id), name: event.repository.fullName },
  ];
  if (event.sha) subjects.push({ kind: "commit", id: event.sha, name: event.sha.slice(0, 7) });
  if (event.pullRequest !== null)
    subjects.push({
      kind: "pull_request",
      id: `${event.repository.id}#${event.pullRequest}`,
      name: `#${event.pullRequest}`,
    });
  for (const id of event.codeAgentIds) subjects.push({ kind: "code_agent", id });
  return subjects;
}

/** A hint for the routine: a failed deployment is high, a failed check medium. */
function severityOf(event: LinkedGithubEvent, type: string): CardSeverity {
  const failed = event.conclusion !== null && FAILED.has(event.conclusion);
  if (type === "github.deployment_status") return failed ? "high" : "low";
  if (type === "github.check") return failed ? "medium" : "info";
  if (type === "github.push" || type === "github.deployment") return "low";
  return "info";
}
