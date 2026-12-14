import {
  and,
  arrayContains,
  asc,
  desc,
  eq,
  gt,
  gte,
  inArray,
  like,
  lt,
  lte,
  ne,
  notInArray,
  or,
  sql,
} from "drizzle-orm";
import { getDb } from "@/lib/platform/db/client";
import { agentScopeFolder } from "../code-agents/adapters/scope";
import { codeAgents } from "../code-agents/schema";
import { projectRepositories } from "../schema";
import type { RepositoryDb } from "../store";
import type { GithubEventSummary, GithubEventType } from "./normalize";
import type { AgentFolder } from "./rows";
import { type GithubEventRow, githubEvents } from "./schema";

/** One event as the read port returns it (see "For the Project Agent" in the module README). */
export type GithubEventView = {
  id: string;
  repositoryId: number;
  type: GithubEventType;
  action: string | null;
  sha: string | null;
  branch: string | null;
  pullRequest: number | null;
  actorLogin: string | null;
  environment: string | null;
  conclusion: string | null;
  occurredAt: string;
  codeAgentIds: string[];
  summary: GithubEventSummary;
};

export type GithubEventFilter = {
  types?: readonly GithubEventType[];
  /** Events at or after this time. */
  since?: Date;
  /** Events at or before this time. */
  until?: Date;
  /** Events whose changed paths touch this code agent's folder. */
  codeAgent?: string;
  /** A full sha, or a prefix of at least 7 hex characters. */
  sha?: string;
  repositoryId?: number;
  /** How many, the newest; `DEFAULT_EVENT_LIMIT` when not given, at most `MAX_EVENT_LIMIT`. */
  limit?: number;
};

/**
 * One event of a repository that is still linked, for a reader across projects (the Project
 * Agent's event source): the view, its project and delivery, and the link's name and default branch.
 */
export type LinkedGithubEvent = GithubEventView & {
  projectId: string;
  deliveryId: string;
  repository: { id: number; fullName: string; defaultBranch: string };
  /** Where this row is in the order of the deliveries: the next read starts after it. */
  position: GithubEventPosition;
};

export type GithubEventInput = Omit<GithubEventRow, "id" | "receivedAt">;

export const DEFAULT_EVENT_LIMIT = 100;
export const MAX_EVENT_LIMIT = 500;
/** How long an event is kept. */
export const EVENT_RETENTION_DAYS = 90;

const SHA_PREFIX = /^[0-9a-f]{7,40}$/i;

/**
 * The read port: a project's GitHub events matching the filter, in time order (the oldest first).
 * Over the limit, the newest ones are kept.
 */
export async function listGithubEvents(
  projectId: string,
  filter: GithubEventFilter = {},
  db: RepositoryDb = getDb(),
): Promise<GithubEventView[]> {
  const where = [eq(githubEvents.projectId, projectId)];
  if (filter.types && filter.types.length > 0)
    where.push(inArray(githubEvents.type, [...filter.types]));
  if (filter.since) where.push(gte(githubEvents.occurredAt, filter.since));
  if (filter.until) where.push(lte(githubEvents.occurredAt, filter.until));
  if (filter.codeAgent) where.push(arrayContains(githubEvents.codeAgentIds, [filter.codeAgent]));
  if (filter.repositoryId !== undefined)
    where.push(eq(githubEvents.repositoryId, filter.repositoryId));
  if (filter.sha !== undefined) {
    if (!SHA_PREFIX.test(filter.sha)) return [];
    const sha = filter.sha.toLowerCase();
    where.push(sha.length === 40 ? eq(githubEvents.sha, sha) : like(githubEvents.sha, `${sha}%`));
  }
  const limit = Math.min(Math.max(1, filter.limit ?? DEFAULT_EVENT_LIMIT), MAX_EVENT_LIMIT);
  const rows = await db
    .select()
    .from(githubEvents)
    .where(and(...where))
    .orderBy(desc(githubEvents.occurredAt), desc(githubEvents.id))
    .limit(limit);
  return rows.reverse().map(view);
}

/**
 * How far a reader of the deliveries got: the received time of a row, as the database holds it
 * (to the microsecond), and the row's id.
 */
export type GithubEventPosition = { receivedAt: string; id: string };

export type LinkedGithubEventRead = {
  /** Read after this position, or after this received time. */
  after: GithubEventPosition | Date;
  /** Read the rows received at or before this time. */
  until: Date;
  /** The most rows of one read. */
  limit: number;
  types: readonly GithubEventType[];
  /** For these types, only the rows with one of these conclusions. */
  onlyConclusions?: { types: readonly GithubEventType[]; conclusions: readonly string[] };
};

/**
 * The events of the projects' linked repositories in the order Ratel received them, oldest first,
 * each with its position for the next read. The read is by the received time, not by GitHub's
 * time of the event: a delivery that comes late (GitHub sent it again, or the endpoint was down)
 * is still read. The event of a repository the project no longer links is left out.
 */
export async function listLinkedGithubEvents(
  projectIds: readonly string[],
  read: LinkedGithubEventRead,
  db: RepositoryDb = getDb(),
): Promise<LinkedGithubEvent[]> {
  if (projectIds.length === 0 || read.types.length === 0) return [];
  const { after, onlyConclusions } = read;
  const rows = await db
    .select({
      event: githubEvents,
      receivedAt: sql<string>`to_char(${githubEvents.receivedAt} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`,
      fullName: projectRepositories.fullName,
      defaultBranch: projectRepositories.defaultBranch,
    })
    .from(githubEvents)
    .innerJoin(
      projectRepositories,
      and(
        eq(projectRepositories.projectId, githubEvents.projectId),
        eq(projectRepositories.repositoryId, githubEvents.repositoryId),
      ),
    )
    .where(
      and(
        inArray(githubEvents.projectId, [...projectIds]),
        inArray(githubEvents.type, [...read.types]),
        after instanceof Date
          ? gt(githubEvents.receivedAt, after)
          : sql`(${githubEvents.receivedAt}, ${githubEvents.id}) > (${after.receivedAt}::timestamptz, ${after.id}::uuid)`,
        lte(githubEvents.receivedAt, read.until),
        onlyConclusions && onlyConclusions.types.length > 0
          ? or(
              notInArray(githubEvents.type, [...onlyConclusions.types]),
              inArray(githubEvents.conclusion, [...onlyConclusions.conclusions]),
            )
          : undefined,
      ),
    )
    .orderBy(asc(githubEvents.receivedAt), asc(githubEvents.id))
    .limit(Math.max(1, read.limit));
  return rows.map(({ event, receivedAt, fullName, defaultBranch }) => ({
    ...view(event),
    projectId: event.projectId,
    deliveryId: event.deliveryId,
    repository: { id: event.repositoryId, fullName, defaultBranch },
    position: { receivedAt, id: event.id },
  }));
}

/** Stores events, one per project and delivery: a delivery stored before is skipped. */
export async function insertGithubEvents(
  rows: readonly GithubEventInput[],
  db: RepositoryDb = getDb(),
): Promise<number> {
  if (rows.length === 0) return 0;
  const inserted = await db
    .insert(githubEvents)
    .values([...rows])
    .onConflictDoNothing({ target: [githubEvents.projectId, githubEvents.deliveryId] })
    .returning({ id: githubEvents.id });
  return inserted.length;
}

/** Deletes the events that occurred more than `EVENT_RETENTION_DAYS` days before `now`. */
export async function sweepGithubEvents(
  now: Date,
  db: RepositoryDb = getDb(),
): Promise<{ deleted: number }> {
  const cutoff = new Date(now.getTime() - EVENT_RETENTION_DAYS * 24 * 60 * 60_000);
  const deleted = await db
    .delete(githubEvents)
    .where(lt(githubEvents.occurredAt, cutoff))
    .returning({ id: githubEvents.id });
  return { deleted: deleted.length };
}

/** The code agents of a repository that its last detection found, with their folders, for `codeAgentIdsFor`. */
export async function codeAgentFolders(
  projectId: string,
  repositoryId: number,
  db: RepositoryDb = getDb(),
): Promise<AgentFolder[]> {
  const rows = await db
    .select({
      id: codeAgents.id,
      folder: agentScopeFolder,
      agentKey: codeAgents.agentKey,
      appFolder: codeAgents.folder,
    })
    .from(codeAgents)
    .where(
      and(
        eq(codeAgents.projectId, projectId),
        eq(codeAgents.repositoryId, repositoryId),
        ne(codeAgents.status, "missing"),
      ),
    )
    .orderBy(asc(codeAgents.folder));
  return rows.map(({ agentKey, appFolder, ...row }) => ({
    ...row,
    ...(agentKey ? { appFolder } : {}),
  }));
}

function view(row: GithubEventRow): GithubEventView {
  return {
    id: row.id,
    repositoryId: row.repositoryId,
    type: row.type,
    action: row.action,
    sha: row.sha,
    branch: row.branch,
    pullRequest: row.pullRequest,
    actorLogin: row.actorLogin,
    environment: row.environment,
    conclusion: row.conclusion,
    occurredAt: row.occurredAt.toISOString(),
    codeAgentIds: row.codeAgentIds,
    summary: row.summary,
  };
}
