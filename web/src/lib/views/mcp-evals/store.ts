import { and, asc, eq, isNotNull, lt, sql } from "drizzle-orm";
import type { getDb } from "@/lib/platform/db/client";
import { codeMcpServerLinks, codeMcpServers } from "../repositories/code-mcp-servers/schema";
import { projectRepositories } from "../repositories/schema";
import type { HostPermit } from "./domain/hosts";
import type { EvalProfile } from "./domain/profile";
import { mcpEvalHostPermits, mcpEvalServers } from "./schema";
import type { ServerTool } from "./server/client";

type Db = Pick<ReturnType<typeof getDb>, "select" | "insert" | "update" | "transaction">;

/** A server of the code with its link and what evals know of it. */
export type EvalServer = {
  server: typeof codeMcpServers.$inferSelect;
  /** The repository, while the project links it. */
  repository: { fullName: string; installationId: number | null } | null;
  /** The key of the server in the traces; null with no link. */
  serverKey: string | null;
  evals: typeof mcpEvalServers.$inferSelect | null;
};

/** The evals of the MCP servers of a project on Postgres. Each read and write names the project. */
export type McpEvalStore = ReturnType<typeof createMcpEvalStore>;

export function createMcpEvalStore(db: Db) {
  const read = (projectId: string, serverId?: string): Promise<EvalServer[]> =>
    db
      .select({
        server: codeMcpServers,
        repository: {
          fullName: projectRepositories.fullName,
          installationId: projectRepositories.installationId,
        },
        serverKey: codeMcpServerLinks.serverKey,
        evals: mcpEvalServers,
      })
      .from(codeMcpServers)
      .leftJoin(
        projectRepositories,
        and(
          eq(projectRepositories.projectId, codeMcpServers.projectId),
          eq(projectRepositories.repositoryId, codeMcpServers.repositoryId),
        ),
      )
      .leftJoin(codeMcpServerLinks, eq(codeMcpServerLinks.serverId, codeMcpServers.id))
      .leftJoin(mcpEvalServers, eq(mcpEvalServers.serverId, codeMcpServers.id))
      .where(
        and(
          eq(codeMcpServers.projectId, projectId),
          serverId === undefined ? undefined : eq(codeMcpServers.id, serverId),
        ),
      )
      .orderBy(asc(codeMcpServers.repositoryId), asc(codeMcpServers.entryPoint));

  /** Writes fields of the row of a server of the project. The caller read the server before. */
  const patch = async (
    projectId: string,
    serverId: string,
    fields: Partial<Omit<typeof mcpEvalServers.$inferInsert, "serverId" | "projectId">>,
  ): Promise<void> => {
    await db
      .insert(mcpEvalServers)
      .values({ serverId, projectId, ...fields })
      .onConflictDoUpdate({
        target: mcpEvalServers.serverId,
        set: fields,
        setWhere: eq(mcpEvalServers.projectId, projectId),
      });
  };

  return {
    list: (projectId: string) => read(projectId),
    async get(projectId: string, serverId: string): Promise<EvalServer | null> {
      return (await read(projectId, serverId))[0] ?? null;
    },

    /**
     * Changes the profile. `change` gets the stored one under the lock of its row, so two changes at
     * once cannot put back what the other took away. It gives the new one, or null to leave it.
     */
    changeProfile: (
      projectId: string,
      serverId: string,
      change: (stored: EvalProfile | null) => EvalProfile | null,
      by: string,
      now: Date,
    ): Promise<void> =>
      db.transaction(async (tx) => {
        await tx.insert(mcpEvalServers).values({ serverId, projectId }).onConflictDoNothing();
        const ofServer = and(
          eq(mcpEvalServers.projectId, projectId),
          eq(mcpEvalServers.serverId, serverId),
        );
        const [row] = await tx
          .select({ profile: mcpEvalServers.profile })
          .from(mcpEvalServers)
          .where(ofServer)
          .for("update");
        const profile = change(row?.profile ?? null);
        if (profile === null) return;
        await tx
          .update(mcpEvalServers)
          .set({ profile, profileBy: by, profileAt: now })
          .where(ofServer);
      }),

    askBuild: (projectId: string, serverId: string, sha: string, now: Date) =>
      patch(projectId, serverId, { buildSha: sha, buildAskedAt: now, buildError: null }),

    /** The builds of a project that wait. */
    async askedBuilds(projectId: string): Promise<Array<{ serverId: string; sha: string }>> {
      const rows = await db
        .select({ serverId: mcpEvalServers.serverId, sha: mcpEvalServers.buildSha })
        .from(mcpEvalServers)
        .where(and(eq(mcpEvalServers.projectId, projectId), isNotNull(mcpEvalServers.buildSha)))
        .orderBy(asc(mcpEvalServers.buildAskedAt));
      return rows.flatMap(({ serverId, sha }) => (sha ? [{ serverId, sha }] : []));
    },

    /** The projects with a build that waits since before this time: their job was lost. */
    async projectsWithAskedBuilds(before: Date): Promise<string[]> {
      const rows = await db
        .select({ projectId: mcpEvalServers.projectId })
        .from(mcpEvalServers)
        .where(and(isNotNull(mcpEvalServers.buildSha), lt(mcpEvalServers.buildAskedAt, before)))
        .groupBy(mcpEvalServers.projectId);
      return rows.map(({ projectId }) => projectId);
    },

    /** Takes a build that waits. False when another job has it. */
    async takeBuild(projectId: string, serverId: string, sha: string): Promise<boolean> {
      const rows = await db
        .update(mcpEvalServers)
        .set({ buildSha: null })
        .where(
          and(
            eq(mcpEvalServers.projectId, projectId),
            eq(mcpEvalServers.serverId, serverId),
            eq(mcpEvalServers.buildSha, sha),
          ),
        )
        .returning({ serverId: mcpEvalServers.serverId });
      return rows.length > 0;
    },

    failBuild: (projectId: string, serverId: string, message: string) =>
      patch(projectId, serverId, { buildError: message }),

    saveCheckRun: (projectId: string, serverId: string, checkRunId: string) =>
      patch(projectId, serverId, { checkRunId }),

    saveTools: (projectId: string, serverId: string, tools: ServerTool[], now: Date) =>
      patch(projectId, serverId, { tools, checkedAt: now }),

    async permits(projectId: string, serverId: string): Promise<HostPermit[]> {
      return db
        .select({
          host: mcpEvalHostPermits.host,
          by: mcpEvalHostPermits.permittedBy,
          at: mcpEvalHostPermits.permittedAt,
        })
        .from(mcpEvalHostPermits)
        .where(
          and(
            eq(mcpEvalHostPermits.projectId, projectId),
            eq(mcpEvalHostPermits.serverId, serverId),
            eq(mcpEvalHostPermits.active, true),
          ),
        )
        .orderBy(asc(mcpEvalHostPermits.host));
    },

    /** One permission for one host. A host that has one keeps the first person and time. */
    async permit(projectId: string, serverId: string, host: string, by: string, now: Date) {
      await db
        .insert(mcpEvalHostPermits)
        .values({ projectId, serverId, host, permittedBy: by, permittedAt: now })
        .onConflictDoNothing({
          target: [mcpEvalHostPermits.serverId, mcpEvalHostPermits.host],
          where: sql`${mcpEvalHostPermits.active}`,
        });
    },

    async revoke(projectId: string, serverId: string, host: string, by: string, now: Date) {
      await db
        .update(mcpEvalHostPermits)
        .set({ active: false, revokedBy: by, revokedAt: now })
        .where(
          and(
            eq(mcpEvalHostPermits.projectId, projectId),
            eq(mcpEvalHostPermits.serverId, serverId),
            eq(mcpEvalHostPermits.host, host),
            eq(mcpEvalHostPermits.active, true),
          ),
        );
    },
  };
}
