import { and, desc, eq, gte, inArray, ne, sql } from "drizzle-orm";
import { REPOSITORY_SOURCE_BUILD_JOB } from "@/lib/jobs/kinds";
import { jobs } from "@/lib/jobs/schema";
import type { getDb } from "@/lib/platform/db/client";
import { projects } from "@/lib/platform/projects/schema";
import type { SandboxBuild } from "../../builder/build-ports";
import { sandboxBuilds } from "../../builder/schema";
import { codeAgents } from "../../code-agents/schema";
import { projectRepositories } from "../../schema";
import type { SourceBuildDeps } from "../build";

type Db = Pick<ReturnType<typeof getDb>, "select">;

/** The reads of a source build on Postgres. */
export function sourceBuildReads(
  db: Db,
): Pick<SourceBuildDeps, "reusable" | "startedToday" | "agent" | "repository"> {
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
      return row?.count ?? 0;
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
