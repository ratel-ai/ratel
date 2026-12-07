import { eq } from "drizzle-orm";
import type { CardSeverity } from "@/lib/agents/cards/domain";
import { agentEventCursors } from "@/lib/agents/schema";
import type { getDb } from "@/lib/platform/db/client";
// The files and not the module's index: the index reaches the composition registry, which imports
// the agents' registration, and that one calls the collect step while `collect.ts` loads.
import type { GithubEventType } from "@/lib/views/repositories/events/normalize";
import {
  type GithubEventPosition,
  type LinkedGithubEvent,
  listLinkedGithubEvents,
} from "@/lib/views/repositories/events/store";
import { repositoryOrganizationIds } from "@/lib/views/repositories/gate";
import type { AgentEventInput, EventSource, EventSubject } from "../types";

/**
 * GitHub as events: one event per stored delivery (`github_events`, written by the webhook) of a
 * repository the project links, in the projects whose organization has `githubRepositories` on.
 * A push is `github.push`, a pull request `github.pull_request`, a deployment
 * `github.deployment`, its status `github.deployment_status`, and a check suite or a workflow run
 * that failed `github.check`. A check that passed or is still running gives no event (a busy
 * pipeline would fill the outbox with them), and neither do reviews and releases. The delivery id
 * is the dedupe key.
 *
 * The source reads the deliveries in the order Ratel received them, from where it stopped
 * (`agent_event_cursors`), at most `limit` rows a pass. So a delivery that comes hours after its
 * event (GitHub sent it again, or the endpoint was down) is still read, and a backlog is read
 * over several passes. `commit` moves the position only once the events are in the outbox. A row
 * of the last seconds waits for the next pass, so an insert that commits late is not passed over.
 */

type Db = ReturnType<typeof getDb>;

export type GithubSourceDeps = {
  /** The organizations, of those given, with `githubRepositories` on. */
  allowed: (organizationIds: string[]) => Promise<string[]>;
  /** The most deliveries one pass reads. */
  limit?: number;
};

const TYPE: Partial<Record<GithubEventType, string>> = {
  push: "github.push",
  pull_request: "github.pull_request",
  deployment: "github.deployment",
  deployment_status: "github.deployment_status",
  check_suite: "github.check",
  workflow_run: "github.check",
};
const CHECK_TYPES: readonly GithubEventType[] = ["check_suite", "workflow_run"];

/** The conclusions of a deployment or a check that went wrong. */
const FAILED = new Set(["failure", "error", "timed_out", "action_required", "startup_failure"]);

export const GITHUB_PASS_LIMIT = 500;
/** A delivery younger than this waits for the next pass. */
const SETTLE_MS = 10_000;
const CURSOR = "github";

const defaultDeps: GithubSourceDeps = {
  allowed: (organizationIds) => repositoryOrganizationIds(organizationIds.map((id) => ({ id }))),
};

export function githubEventSource(db: () => Db, deps: GithubSourceDeps = defaultDeps): EventSource {
  // The last row of the latest collect: `commit` remembers it.
  let reached: GithubEventPosition | null = null;
  return {
    name: "github",
    async collect({ projects, since, now }) {
      reached = null;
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
        {
          // The first pass starts at the look-back of the collect.
          after: (await readPosition(db())) ?? since,
          until: new Date(now.getTime() - SETTLE_MS),
          limit: deps.limit ?? GITHUB_PASS_LIMIT,
          types: Object.keys(TYPE) as GithubEventType[],
          onlyConclusions: { types: CHECK_TYPES, conclusions: [...FAILED] },
        },
        db(),
      );
      reached = events.at(-1)?.position ?? null;
      return events.flatMap((event) => {
        const type = TYPE[event.type];
        if (!type) return [];
        return [toAgentEvent(event, type, organizationOf.get(event.projectId) ?? "")];
      });
    },

    async commit() {
      if (!reached) return;
      const position = JSON.stringify(reached);
      await db()
        .insert(agentEventCursors)
        .values({ source: CURSOR, position })
        .onConflictDoUpdate({
          target: agentEventCursors.source,
          set: { position, updatedAt: new Date() },
        });
      reached = null;
    },
  };
}

async function readPosition(db: Db): Promise<GithubEventPosition | null> {
  const [row] = await db
    .select({ position: agentEventCursors.position })
    .from(agentEventCursors)
    .where(eq(agentEventCursors.source, CURSOR));
  if (!row) return null;
  try {
    const { receivedAt, id } = JSON.parse(row.position) as Partial<GithubEventPosition>;
    return typeof receivedAt === "string" && typeof id === "string" ? { receivedAt, id } : null;
  } catch {
    return null;
  }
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
      ...(type === "github.deployment_status" ? { deploymentKey: deploymentKey(event) } : {}),
    },
    severity: severityOf(event, type),
    dedupeKey: `github:${event.deliveryId}`,
  };
}

/**
 * What makes two deployment statuses the same news: the commit, the environment and whether it
 * failed. A trigger dedupes on it, so a failure is kept beside a success of the same commit.
 */
function deploymentKey(event: LinkedGithubEvent): string {
  const failed = event.conclusion !== null && FAILED.has(event.conclusion);
  return `${event.environment ?? "unknown"}:${event.sha ?? "unknown"}:${failed ? "failed" : "ok"}`;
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
