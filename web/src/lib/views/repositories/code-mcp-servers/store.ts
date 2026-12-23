import { and, eq, inArray, isNotNull, isNull, ne } from "drizzle-orm";
import { telemetryReadClient } from "@/lib/platform/clickhouse/read-store";
import { getDb } from "@/lib/platform/db/client";
import { lockProjectScope } from "@/lib/platform/db/project-lock";
import { chProvidedServers } from "../clickhouse-reads";
import type { Language } from "../code-agents/domain/frameworks";
import { projectRepositories } from "../schema";
import type { CodeMcpServerStore } from "./detect";
import type { ServerLinkChoice, ServerProfile } from "./domain/score";
import type { LinkServersDeps } from "./link";
import { codeMcpServerLinks, codeMcpServers } from "./schema";

export type StoreDb = Pick<
  ReturnType<typeof getDb>,
  "select" | "selectDistinct" | "insert" | "update" | "delete" | "execute" | "transaction"
>;

/** The most servers of the traces, and tools of each, that one scoring reads. */
const LIMITS = { servers: 200, tools: 1_000 };
/** The lock that a write of a project's server links holds. */
export const LINKS_LOCK = "code_mcp_server_links";

/** The servers of the code in Postgres, for the detection. */
export function codeMcpServerStore(db: StoreDb = getDb()): CodeMcpServerStore {
  return {
    async list(projectId, repositoryId) {
      const rows = await db
        .select()
        .from(codeMcpServers)
        .where(
          and(
            eq(codeMcpServers.projectId, projectId),
            eq(codeMcpServers.repositoryId, repositoryId),
          ),
        );
      return rows.map(({ id, folder, language, entryPoint, name, tools }) => ({
        id,
        folder,
        language: language as Language,
        entryPoint,
        name,
        tools,
      }));
    },

    save: ({ projectId, repositoryId, sha, now }, servers, missing) =>
      db.transaction(async (tx) => {
        for (const { id, server } of servers) {
          const values = {
            ...server,
            status: "detected" as const,
            detectedAtSha: sha,
            detectedAt: now,
            updatedAt: now,
          };
          if (id === null) {
            await tx.insert(codeMcpServers).values({ projectId, repositoryId, ...values });
          } else {
            await tx
              .update(codeMcpServers)
              .set(values)
              .where(and(eq(codeMcpServers.projectId, projectId), eq(codeMcpServers.id, id)));
          }
        }
        if (missing.length === 0) return;
        await tx
          .update(codeMcpServers)
          .set({ status: "missing", updatedAt: now })
          .where(
            and(eq(codeMcpServers.projectId, projectId), inArray(codeMcpServers.id, [...missing])),
          );
      }),
  };
}

/** The links in Postgres and the traces in ClickHouse, for the linking. */
export function codeMcpServerLinkStore(db: StoreDb = getDb()): Omit<LinkServersDeps, "now"> & {
  /** The projects with a server of the code that has no link, chosen or manual. */
  projectsWithUnlinked(): Promise<string[]>;
} {
  return {
    servers: (projectId) => readServers(db, projectId),

    serverKeys: async (projectId, since) =>
      chProvidedServers(await telemetryReadClient(), projectId, since, LIMITS),

    save: (projectId, choose, observed, now) =>
      db.transaction(async (tx) => {
        await lockProjectScope(tx, LINKS_LOCK, projectId);
        const stored = await tx
          .select({
            serverId: codeMcpServerLinks.serverId,
            serverKey: codeMcpServerLinks.serverKey,
            source: codeMcpServerLinks.source,
          })
          .from(codeMcpServerLinks)
          .where(eq(codeMcpServerLinks.projectId, projectId));
        const manual = stored.filter((link) => link.source === "manual");
        const choice = choose({
          servers: await readServers(tx, projectId),
          manual: {
            servers: new Set(manual.map((link) => link.serverId)),
            keys: new Set(manual.flatMap((link) => link.serverKey ?? [])),
          },
        });
        await replaceLinks(tx, projectId, stored, choice, observed, now);
        return { linked: choice.links.length };
      }),

    async projectsWithUnlinked() {
      const rows = await db
        .selectDistinct({ projectId: codeMcpServers.projectId })
        .from(codeMcpServers)
        .leftJoin(codeMcpServerLinks, eq(codeMcpServerLinks.serverId, codeMcpServers.id))
        .where(and(isNull(codeMcpServerLinks.serverId), eq(codeMcpServers.status, "detected")));
      return rows.map((row) => row.projectId);
    },
  };
}

/** The servers that the last detection found, of the repositories that the project links. */
async function readServers(
  db: Pick<StoreDb, "select">,
  projectId: string,
): Promise<ServerProfile[]> {
  const rows = await db
    .select({ server: codeMcpServers, repository: projectRepositories.fullName })
    .from(codeMcpServers)
    // A repository that the project does not link any more is left out.
    .innerJoin(
      projectRepositories,
      and(
        eq(projectRepositories.projectId, codeMcpServers.projectId),
        eq(projectRepositories.repositoryId, codeMcpServers.repositoryId),
      ),
    )
    .where(and(eq(codeMcpServers.projectId, projectId), eq(codeMcpServers.status, "detected")));
  return rows.map(({ server, repository }) => ({
    id: server.id,
    name: server.name,
    packageName: server.packageName,
    folder: server.folder,
    repository,
    tools: server.tools,
    possibleTools: server.possibleTools,
  }));
}

/**
 * Writes a scoring over the automatic links. A link that this scoring does not choose again goes,
 * unless its key had no call in the window: a quiet server keeps its link.
 */
async function replaceLinks(
  tx: Pick<StoreDb, "insert" | "update" | "delete">,
  projectId: string,
  stored: readonly { serverId: string; serverKey: string | null; source: string }[],
  choice: ServerLinkChoice,
  observed: ReadonlySet<string>,
  now: Date,
): Promise<void> {
  const chosenServers = new Set(choice.links.map((link) => link.serverId));
  const chosenKeys = new Set(choice.links.map((link) => link.serverKey));
  const dropped = stored.filter(
    (link) =>
      link.source !== "manual" &&
      (chosenServers.has(link.serverId) ||
        link.serverKey === null ||
        chosenKeys.has(link.serverKey) ||
        observed.has(link.serverKey)),
  );
  if (dropped.length > 0) {
    await tx.delete(codeMcpServerLinks).where(
      and(
        eq(codeMcpServerLinks.projectId, projectId),
        ne(codeMcpServerLinks.source, "manual"),
        inArray(
          codeMcpServerLinks.serverId,
          dropped.map((link) => link.serverId),
        ),
      ),
    );
  }
  if (choice.links.length > 0) {
    await tx.insert(codeMcpServerLinks).values(
      choice.links.map((link) => ({
        serverId: link.serverId,
        projectId,
        serverKey: link.serverKey,
        source: link.source,
        confidence: link.score,
        reasons: link.reasons,
        decidedAt: now,
      })),
    );
  }
  await tx
    .update(codeMcpServers)
    .set({ unlinked: null })
    .where(and(eq(codeMcpServers.projectId, projectId), isNotNull(codeMcpServers.unlinked)));
  for (const { serverId, ...unlinked } of choice.unlinked) {
    await tx
      .update(codeMcpServers)
      .set({ unlinked })
      .where(and(eq(codeMcpServers.projectId, projectId), eq(codeMcpServers.id, serverId)));
  }
}
