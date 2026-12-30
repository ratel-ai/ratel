import {
  and,
  asc,
  desc,
  eq,
  gt,
  inArray,
  lt,
  lte,
  ne,
  notExists,
  or,
  type SQL,
  sql,
} from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { REPOSITORY_BEFORE_AFTER_JOB } from "@/lib/jobs/kinds";
import { enqueueJob } from "@/lib/jobs/queries";
import { jobs } from "@/lib/jobs/schema";
import { getDb } from "@/lib/platform/db/client";
import { sandboxes, sandboxVersions } from "@/lib/views/sandboxes/schema";
import { agentScopeFolder } from "../code-agents/adapters/scope";
import { codeAgents } from "../code-agents/schema";
import { repositoryCommits } from "../schema";
import type { AgentFacts } from "./agents";
import {
  type BeforeAfterDeps,
  type BeforeAfterPayload,
  type Check,
  type CheckPatch,
  type CheckRun,
  type CheckSelection,
  type CheckState,
  type CheckStore,
  IMAGE_WAIT_MS,
  short,
  waitingReason,
} from "./check";
import { type PullRequestCheckRow, pullRequestChecks } from "./schema";

type Db = Pick<ReturnType<typeof getDb>, "select" | "insert" | "update">;

/** The versions of one commit that a check reads: more than the sandboxes that one push makes. */
const MAX_VERSIONS_OF_COMMIT = 20;

const UNFINISHED: CheckState[] = ["waiting_image", "running"];

/** The checks on Postgres. */
export function checkStore(db: Db = getDb()): CheckStore {
  return {
    async open(key, waitUntil) {
      await db
        .insert(pullRequestChecks)
        .values({ ...key, state: "waiting_image", waitUntil })
        .onConflictDoNothing();
      const [row] = await db
        .select()
        .from(pullRequestChecks)
        .where(
          and(
            eq(pullRequestChecks.projectId, key.projectId),
            eq(pullRequestChecks.repositoryId, key.repositoryId),
            eq(pullRequestChecks.pullRequest, key.pullRequest),
            eq(pullRequestChecks.headSha, key.headSha),
          ),
        );
      return toCheck(row);
    },
    async get(id) {
      const [row] = await db.select().from(pullRequestChecks).where(eq(pullRequestChecks.id, id));
      return row ? toCheck(row) : null;
    },
    async update(id, patch: CheckPatch) {
      await db
        .update(pullRequestChecks)
        .set({ ...patch, updatedAt: new Date() })
        .where(eq(pullRequestChecks.id, id));
    },
    async claim(id, startBy) {
      const rows = await db
        .update(pullRequestChecks)
        .set({ state: "running", waitUntil: startBy, updatedAt: new Date() })
        .where(and(eq(pullRequestChecks.id, id), eq(pullRequestChecks.state, "waiting_image")))
        .returning({ id: pullRequestChecks.id });
      return rows.length > 0;
    },
    async supersede(check) {
      const samePr = and(
        eq(pullRequestChecks.projectId, check.projectId),
        eq(pullRequestChecks.repositoryId, check.repositoryId),
        eq(pullRequestChecks.pullRequest, check.pullRequest),
        ne(pullRequestChecks.id, check.id),
      );
      const [newer] = await db
        .select({ id: pullRequestChecks.id })
        .from(pullRequestChecks)
        .where(and(samePr, gt(pullRequestChecks.createdAt, check.createdAt)))
        .limit(1);
      if (newer) return "stale";
      await db
        .update(pullRequestChecks)
        .set({
          state: "skipped",
          reason: `a newer commit (${check.headSha.slice(0, 7)}) supersedes it`,
          waitUntil: null,
          updatedAt: new Date(),
        })
        .where(
          and(
            samePr,
            lt(pullRequestChecks.createdAt, check.createdAt),
            inArray(pullRequestChecks.state, UNFINISHED),
          ),
        );
      return "current";
    },
    async renewWait({ projectId, repositoryId, sha }, waitUntil) {
      const newer = alias(pullRequestChecks, "newer");
      const newerOfPr = db
        .select({ id: newer.id })
        .from(newer)
        .where(
          and(
            eq(newer.projectId, pullRequestChecks.projectId),
            eq(newer.repositoryId, pullRequestChecks.repositoryId),
            eq(newer.pullRequest, pullRequestChecks.pullRequest),
            gt(newer.createdAt, pullRequestChecks.createdAt),
          ),
        );
      const rows = await db
        .update(pullRequestChecks)
        .set({
          state: "waiting_image",
          reason: waitingReason(short(sha)),
          waitUntil,
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(pullRequestChecks.projectId, projectId),
            eq(pullRequestChecks.repositoryId, repositoryId),
            eq(pullRequestChecks.headSha, sha),
            or(
              eq(pullRequestChecks.state, "waiting_image"),
              and(eq(pullRequestChecks.state, "timed_out"), notExists(newerOfPr)),
            ),
          ),
        )
        .returning();
      return rows.map(toCheck);
    },
    async timeOut(id, now, reason) {
      const rows = await db
        .update(pullRequestChecks)
        .set({ state: "timed_out", reason, waitUntil: null, updatedAt: new Date() })
        .where(
          and(
            eq(pullRequestChecks.id, id),
            eq(pullRequestChecks.state, "waiting_image"),
            lte(pullRequestChecks.waitUntil, now),
          ),
        )
        .returning({ id: pullRequestChecks.id });
      return rows.length > 0;
    },
    async active(limit) {
      const rows = await db
        .select()
        .from(pullRequestChecks)
        .where(inArray(pullRequestChecks.state, UNFINISHED))
        .orderBy(asc(pullRequestChecks.updatedAt), asc(pullRequestChecks.id))
        .limit(limit);
      return rows.map(toCheck);
    },
    async newest(projectId, repositoryId, pullRequest) {
      const [row] = await db
        .select()
        .from(pullRequestChecks)
        .where(
          and(
            eq(pullRequestChecks.projectId, projectId),
            eq(pullRequestChecks.repositoryId, repositoryId),
            eq(pullRequestChecks.pullRequest, pullRequest),
          ),
        )
        .orderBy(desc(pullRequestChecks.createdAt), desc(pullRequestChecks.id))
        .limit(1);
      return row ? toCheck(row) : null;
    },
    async recent(projectId, limit) {
      const rows = await db
        .select()
        .from(pullRequestChecks)
        .where(eq(pullRequestChecks.projectId, projectId))
        .orderBy(desc(pullRequestChecks.createdAt), desc(pullRequestChecks.id))
        .limit(limit);
      return rows.map(toCheck);
    },
  };
}

/** The commits of linked repositories, as the before/after reads them. */
export function commitFacts(db: Db = getDb()): BeforeAfterDeps["commits"] {
  /**
   * The versions of the commits that `where` keeps: the newest commit first, then the newest
   * version. The row of a commit names only its last version, so with two sandboxes the commit that
   * a version itself names counts too. Two queries: one join on both would read each version with
   * each commit.
   */
  const versionsWhere = async (where: SQL | undefined, limit: number): Promise<string[]> => {
    const joins = [
      eq(sandboxVersions.id, repositoryCommits.sandboxVersionId),
      and(
        eq(sandboxVersions.projectId, repositoryCommits.projectId),
        eq(sandboxVersions.gitCommit, repositoryCommits.sha),
        eq(sandboxVersions.gitDirty, false),
      ),
    ];
    const found = await Promise.all(
      joins.map((join) =>
        db
          .select({
            id: sandboxVersions.id,
            receivedAt: repositoryCommits.receivedAt,
            createdAt: sandboxVersions.createdAt,
          })
          .from(repositoryCommits)
          .innerJoin(sandboxVersions, join)
          .innerJoin(
            sandboxes,
            and(
              eq(sandboxes.id, sandboxVersions.sandboxId),
              eq(sandboxes.projectId, repositoryCommits.projectId),
            ),
          )
          .where(where)
          .orderBy(desc(repositoryCommits.receivedAt), desc(sandboxVersions.createdAt))
          .limit(limit),
      ),
    );
    const newestFirst = found
      .flat()
      .sort(
        (a, b) =>
          b.receivedAt.getTime() - a.receivedAt.getTime() ||
          b.createdAt.getTime() - a.createdAt.getTime(),
      );
    return [...new Set(newestFirst.map(({ id }) => id))].slice(0, limit);
  };
  const newestReady = async (sandbox: string, where: SQL | undefined): Promise<string | null> => {
    const ready = and(where, eq(sandboxes.name, sandbox), eq(sandboxVersions.status, "ready"));
    return (await versionsWhere(ready, 1))[0] ?? null;
  };
  return {
    async find(projectId, repositoryId, sha) {
      const [row] = await db
        .select({
          sandboxVersionId: repositoryCommits.sandboxVersionId,
          diff: repositoryCommits.diff,
          diffTruncated: repositoryCommits.diffTruncated,
        })
        .from(repositoryCommits)
        .where(
          and(
            eq(repositoryCommits.projectId, projectId),
            eq(repositoryCommits.repositoryId, repositoryId),
            eq(repositoryCommits.sha, sha),
          ),
        );
      return row ?? null;
    },
    versionsAt(projectId, repositoryId, sha) {
      return versionsWhere(
        and(
          eq(repositoryCommits.projectId, projectId),
          eq(repositoryCommits.repositoryId, repositoryId),
          eq(repositoryCommits.sha, sha),
        ),
        MAX_VERSIONS_OF_COMMIT,
      );
    },
    readyVersionAt(projectId, repositoryId, sha, sandbox) {
      return newestReady(
        sandbox,
        and(
          eq(repositoryCommits.projectId, projectId),
          eq(repositoryCommits.repositoryId, repositoryId),
          eq(repositoryCommits.sha, sha),
        ),
      );
    },
    newestReadyOnBranch(projectId, repositoryId, branch, sandbox) {
      return newestReady(
        sandbox,
        and(
          eq(repositoryCommits.projectId, projectId),
          eq(repositoryCommits.repositoryId, repositoryId),
          eq(repositoryCommits.branch, branch),
        ),
      );
    },
  };
}

/**
 * Queues the before/after of a pull request once: a job of the same pull request that still waits
 * takes the newest head commit instead of a second job, so a burst of pushes runs one. Only the
 * webhook knows the newest head (`replace`); a resume of a waiting check (a push, the drain step)
 * leaves a waiting job as it is, since that job's check supersedes the older one.
 */
export async function queueBeforeAfter(
  input: { projectId: string } & BeforeAfterPayload,
  db: Db = getDb(),
  { replace = true }: { replace?: boolean } = {},
): Promise<{ id: string }> {
  const { projectId, repositoryId, pullRequest, headSha, baseSha } = input;
  const payload: BeforeAfterPayload = { repositoryId, pullRequest, headSha, baseSha };
  const waitingJob = and(
    eq(jobs.projectId, projectId),
    eq(jobs.kind, REPOSITORY_BEFORE_AFTER_JOB),
    eq(jobs.status, "queued"),
    sql`(${jobs.payload}->>'repositoryId')::bigint = ${payload.repositoryId}`,
    sql`(${jobs.payload}->>'pullRequest')::int = ${payload.pullRequest}`,
  );
  const [found] = replace
    ? await db.update(jobs).set({ payload }).where(waitingJob).returning({ id: jobs.id })
    : await db.select({ id: jobs.id }).from(jobs).where(waitingJob).limit(1);
  if (found) return found;
  return enqueueJob({ projectId, kind: REPOSITORY_BEFORE_AFTER_JOB, payload }, db);
}

/**
 * Queues the checks that need the image of a commit that `ratel push --ci` just pushed, with a new
 * wait: the ones that wait, and a `timed_out` one that is still the newest of its pull request.
 */
export async function resumeWaitingChecks(
  input: { projectId: string; repositoryId: number; sha: string },
  db: Db = getDb(),
): Promise<number> {
  const waiting = await checkStore(db).renewWait(input, new Date(Date.now() + IMAGE_WAIT_MS));
  for (const check of waiting) await queueBeforeAfter(check, db, { replace: false });
  return waiting.length;
}

/** The code agents of a repository that its last detection found (not `missing`). */
export function agentFacts(db: Db = getDb()) {
  return async (projectId: string, repositoryId: number): Promise<AgentFacts[]> => {
    const rows = await db
      .select({
        name: codeAgents.name,
        folder: agentScopeFolder,
        agentKey: codeAgents.agentKey,
        appFolder: codeAgents.folder,
        model: codeAgents.model,
        prompts: codeAgents.prompts,
        tools: codeAgents.tools,
      })
      .from(codeAgents)
      .where(
        and(
          eq(codeAgents.projectId, projectId),
          eq(codeAgents.repositoryId, repositoryId),
          ne(codeAgents.status, "missing"),
        ),
      )
      .orderBy(asc(codeAgents.folder), asc(codeAgents.language));
    return rows.map(({ agentKey, appFolder, ...row }) => ({
      ...row,
      ...(agentKey ? { appFolder } : {}),
      prompts: row.prompts.map(({ name, text }) => ({ name, text })),
      tools: row.tools.map((tool) => tool.name),
    }));
  };
}

function toCheck(row: PullRequestCheckRow): Check {
  return {
    id: row.id,
    projectId: row.projectId,
    repositoryId: row.repositoryId,
    pullRequest: row.pullRequest,
    headSha: row.headSha,
    baseSha: row.baseSha,
    state: row.state as CheckState,
    reason: row.reason,
    selection: (row.selection as CheckSelection | null) ?? null,
    beforeVersionId: row.beforeVersionId,
    afterVersionId: row.afterVersionId,
    runs: row.runs as CheckRun[],
    commentId: row.commentId,
    waitUntil: row.waitUntil,
    sourceBuildId: row.sourceBuildId,
    createdAt: row.createdAt,
  };
}
