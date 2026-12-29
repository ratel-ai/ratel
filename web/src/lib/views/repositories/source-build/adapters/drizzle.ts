import { and, desc, eq, gte, inArray, like, ne, sql } from "drizzle-orm";
import { REPOSITORY_SOURCE_BUILD_JOB } from "@/lib/jobs/kinds";
import { jobs } from "@/lib/jobs/schema";
import type { getDb } from "@/lib/platform/db/client";
import { projects } from "@/lib/platform/projects/schema";
import { SERVER_NAMES } from "@/lib/views/sandboxes/domain/server-image";
import { sandboxes, sandboxVersions } from "@/lib/views/sandboxes/schema";
import type { SourceBuildFacts } from "../../before-after/check";
import type { SandboxBuild } from "../../builder/build-ports";
import { sandboxBuilds } from "../../builder/schema";
import { codeAgents } from "../../code-agents/schema";
import { projectRepositories } from "../../schema";
import type { SourceBuildDeps } from "../build";

type Db = Pick<ReturnType<typeof getDb>, "select" | "selectDistinctOn" | "update">;

/** The reads of a source build on Postgres, and the take-over of a merged one. */
export function sourceBuildReads(
  db: Db,
): Pick<SourceBuildDeps, "reusable" | "adopt" | "startedToday" | "agent" | "repository"> {
  return {
    async reusable(codeAgentId, commitSha) {
      const [row] = await db
        .select()
        .from(sandboxBuilds)
        .where(
          and(
            eq(sandboxBuilds.codeAgentId, codeAgentId),
            eq(sandboxBuilds.commitSha, commitSha),
            eq(sandboxBuilds.kind, "source"),
            ne(sandboxBuilds.state, "failed"),
          ),
        )
        .orderBy(desc(sandboxBuilds.createdAt))
        .limit(1);
      return (row as SandboxBuild | undefined) ?? null;
    },

    async adopt(buildId, branch) {
      const [build] = await db
        .select({ projectId: sandboxBuilds.projectId, sha: sandboxBuilds.commitSha })
        .from(sandboxBuilds)
        .where(eq(sandboxBuilds.id, buildId));
      if (!build) return null;
      // The versions first: when the second write fails, the next delivery does both again. Each
      // version of the commit that Ratel built is merged code now, whichever agent it is of.
      await db
        .update(sandboxVersions)
        .set({ gitBranch: branch, gitPullRequest: null, gitPullRequestTitle: null })
        .where(
          and(
            eq(sandboxVersions.projectId, build.projectId),
            eq(sandboxVersions.gitCommit, build.sha),
            eq(sandboxVersions.source, "ratel_build"),
          ),
        );
      const [row] = await db
        .update(sandboxBuilds)
        .set({ trigger: "push", branch, pullRequest: null, pullRequestTitle: null })
        .where(eq(sandboxBuilds.id, buildId))
        .returning();
      return (row as SandboxBuild | undefined) ?? null;
    },

    async startedToday(organizationId, now) {
      const day = new Date(`${now.toISOString().slice(0, 10)}T00:00:00Z`);
      const [row] = await db
        .select({ count: sql<number>`count(*)::int` })
        .from(sandboxBuilds)
        .innerJoin(projects, eq(projects.id, sandboxBuilds.projectId))
        .where(
          and(
            eq(projects.organizationId, organizationId),
            eq(sandboxBuilds.kind, "source"),
            gte(sandboxBuilds.startedAt, day),
          ),
        );
      // The images of MCP servers count too: they are the same work (`views/mcp-evals`).
      const [servers] = await db
        .select({ count: sql<number>`count(*)::int` })
        .from(sandboxVersions)
        .innerJoin(sandboxes, eq(sandboxes.id, sandboxVersions.sandboxId))
        .innerJoin(projects, eq(projects.id, sandboxVersions.projectId))
        .where(
          and(
            eq(projects.organizationId, organizationId),
            like(sandboxes.name, SERVER_NAMES),
            gte(sandboxVersions.createdAt, day),
          ),
        );
      return (row?.count ?? 0) + (servers?.count ?? 0);
    },

    async agent(projectId, codeAgentId) {
      const [row] = await db
        .select({
          name: codeAgents.name,
          folder: codeAgents.folder,
          dockerfilePath: codeAgents.dockerfilePath,
          configPath: codeAgents.configPath,
          repositoryId: codeAgents.repositoryId,
        })
        .from(codeAgents)
        .where(and(eq(codeAgents.id, codeAgentId), eq(codeAgents.projectId, projectId)));
      return row ?? null;
    },

    async repository(projectId, repositoryId) {
      const [row] = await db
        .select({
          installationId: projectRepositories.installationId,
          fullName: projectRepositories.fullName,
          defaultBranch: projectRepositories.defaultBranch,
        })
        .from(projectRepositories)
        .where(
          and(
            eq(projectRepositories.projectId, projectId),
            eq(projectRepositories.repositoryId, repositoryId),
          ),
        );
      if (!row || row.installationId === null) return null;
      return { ...row, installationId: row.installationId };
    },
  };
}

/** The code agents of a repository whose image Ratel builds (`ratel_build` on the image path). */
export function ratelBuildAgents(db: Db) {
  return async (projectId: string, repositoryId: number) =>
    db
      .select({ id: codeAgents.id, folder: codeAgents.folder })
      .from(codeAgents)
      .where(
        and(
          eq(codeAgents.projectId, projectId),
          eq(codeAgents.repositoryId, repositoryId),
          eq(codeAgents.sandboxPath, "image"),
          eq(codeAgents.imageSource, "ratel_build"),
          ne(codeAgents.status, "missing"),
        ),
      );
}

/** The states of a source build that ended. */
const ENDED = ["ready", "failed"];

/**
 * How the image of a commit comes (`BeforeAfterDeps.sourceBuild`): `ci` when no agent of the
 * repository is `Build on Ratel`, else the source build at the commit that decides: a change can
 * touch more than one agent, so one that still runs comes first, then a failed one.
 */
export function sourceBuildFacts(db: Db) {
  const agents = ratelBuildAgents(db);
  return async (
    projectId: string,
    repositoryId: number,
    sha: string,
  ): Promise<SourceBuildFacts> => {
    const ids = (await agents(projectId, repositoryId)).map((agent) => agent.id);
    if (ids.length === 0) return { mode: "ci" };
    // The newest build of each agent: a build can start again after a failure.
    const rows = await db
      .selectDistinctOn([sandboxBuilds.codeAgentId], {
        id: sandboxBuilds.id,
        state: sandboxBuilds.state,
        reason: sandboxBuilds.reason,
      })
      .from(sandboxBuilds)
      .where(
        and(
          inArray(sandboxBuilds.codeAgentId, ids),
          eq(sandboxBuilds.commitSha, sha),
          eq(sandboxBuilds.kind, "source"),
        ),
      )
      .orderBy(sandboxBuilds.codeAgentId, desc(sandboxBuilds.createdAt));
    const build =
      rows.find(({ state }) => !ENDED.includes(state)) ??
      rows.find(({ state }) => state === "failed") ??
      rows[0];
    return { mode: "ratel_build", build: build ?? null };
  };
}

/** The running jobs of source builds that are in time: the reaper spares them. */
export async function liveSourceBuildJobIds(db: Db, since: Date): Promise<string[]> {
  const rows = await db
    .select({ id: jobs.id })
    .from(jobs)
    .innerJoin(sandboxBuilds, sql`${sandboxBuilds.id}::text = ${jobs.payload}->>'buildId'`)
    .where(
      and(
        eq(jobs.status, "running"),
        eq(jobs.kind, REPOSITORY_SOURCE_BUILD_JOB),
        inArray(sandboxBuilds.state, ["building"]),
        gte(sandboxBuilds.startedAt, since),
      ),
    );
  return rows.map((row) => row.id);
}
