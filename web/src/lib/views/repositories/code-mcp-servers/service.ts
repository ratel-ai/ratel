import { and, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { telemetryReadClient } from "@/lib/platform/clickhouse/read-store";
import { getDb } from "@/lib/platform/db/client";
import { lockProjectScope } from "@/lib/platform/db/project-lock";
import { getLogger } from "@/lib/platform/logger";
import { chProvidedServerKeys } from "../clickhouse-reads";
import { listDetectionStatuses } from "../code-agents/service";
import type { DetectionStatus } from "../code-agents/status";
import { projectRepositories } from "../schema";
import type { ServerFramework, Transport } from "./domain/frameworks";
import {
  labelOf,
  type ServerLinkReason,
  type ServerLinkSource,
  type ServerUnlinked,
} from "./domain/score";
import { linkMcpServers } from "./link";
import { codeMcpServerLinks, codeMcpServers } from "./schema";
import { codeMcpServerLinkStore, LINKS_LOCK, type StoreDb } from "./store";

/**
 * The MCP servers of the code as Settings > Repositories and the MCP tools `code_mcp_server_*`
 * read them, and the correction of a link. A person's choice (`manual`) stays: no detection and no
 * scoring replaces it.
 */

export type CodeMcpServerView = {
  id: string;
  repositoryId: number;
  /** `owner/name`, or null for a repository the project no longer links. */
  repository: string | null;
  folder: string;
  language: string;
  /** The file that builds the server. */
  entryPoint: string;
  /** Its name in the code, else its package, folder or repository name. */
  name: string;
  /** The name in the code; null when the code computes it. */
  codeName: string | null;
  framework: ServerFramework;
  /** Empty when the code shows none. */
  transports: Transport[];
  /** The names of the tools its own files register. */
  tools: string[];
  /** It also takes tools whose names its own files do not show, so `tools` is not all of them. */
  moreTools: boolean;
  dockerfilePath: string | null;
  /** `detected`, or `missing`: the last detection did not find it. */
  status: "detected" | "missing";
  detectedAtSha: string;
  detectedAt: string;
  /** Null with no link. A manual link with a null `serverKey`: a person says it has none. */
  link: {
    serverKey: string | null;
    source: ServerLinkSource;
    confidence: number;
    /** Why the scoring linked it ([] for a manual link). */
    reasons: ServerLinkReason[];
  } | null;
  /** Why the last scoring left it unlinked; null when it has a link or no scoring ran. */
  unlinked: ServerUnlinked | null;
};

export type CodeMcpServerList = {
  servers: CodeMcpServerView[];
  /** The MCP servers that report their own calls in the last 30 days, to choose a link from. */
  serverKeys: string[];
  /** The last detection of each repository, by repository id. */
  detections: Record<number, DetectionStatus>;
};

const KEY_WINDOW_MS = 30 * 24 * 60 * 60_000;
const MAX_KEYS = 200;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** What a person chooses for a server's link. */
export const mcpServerLinkChoiceSchema = z.discriminatedUnion("link", [
  z.object({ link: z.literal("manual"), serverKey: z.string().trim().min(1).max(256) }).strict(),
  z.object({ link: z.literal("none") }).strict(),
  z.object({ link: z.literal("auto") }).strict(),
]);

export type McpServerLinkChoice = z.infer<typeof mcpServerLinkChoiceSchema>;

export type McpServerLinkResult =
  | { ok: true }
  | { ok: false; reason: "not_found" | "unknown_key" }
  /** Another server has a manual link to this key; `by` is its name. */
  | { ok: false; reason: "key_taken"; by: string };

export async function listCodeMcpServers(
  projectId: string,
  options: { repositoryId?: number; now?: Date } = {},
  db: StoreDb = getDb(),
): Promise<CodeMcpServerList> {
  const [rows, serverKeys, detections] = await Promise.all([
    db
      .select({
        server: codeMcpServers,
        repository: projectRepositories.fullName,
        link: codeMcpServerLinks,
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
      .where(
        and(
          eq(codeMcpServers.projectId, projectId),
          options.repositoryId === undefined
            ? undefined
            : eq(codeMcpServers.repositoryId, options.repositoryId),
        ),
      )
      .orderBy(
        sql`${codeMcpServers.status} = 'missing'`,
        codeMcpServers.repositoryId,
        codeMcpServers.folder,
        codeMcpServers.entryPoint,
      ),
    knownServerKeys(projectId, options.now ?? new Date()),
    listDetectionStatuses(projectId, db),
  ]);
  return {
    servers: rows.map(viewOf),
    serverKeys: serverKeys.sort(),
    detections: Object.fromEntries(
      Object.entries(detections).filter(
        ([id]) => options.repositoryId === undefined || Number(id) === options.repositoryId,
      ),
    ),
  };
}

/**
 * Sets a person's choice for the link of a server: a key of the traces, no link, or Ratel's own
 * decision again. The other servers are scored again after it.
 */
export async function setMcpServerLink(
  projectId: string,
  serverId: string,
  choice: McpServerLinkChoice,
  now: Date = new Date(),
  db: StoreDb = getDb(),
): Promise<McpServerLinkResult> {
  if (!UUID.test(serverId)) return { ok: false, reason: "not_found" };
  const known = choice.link === "manual" ? await knownServerKeys(projectId, now) : [];
  const result = await db.transaction(async (tx): Promise<McpServerLinkResult> => {
    await lockProjectScope(tx, LINKS_LOCK, projectId);
    const [server] = await tx
      .select({ id: codeMcpServers.id })
      .from(codeMcpServers)
      .where(and(eq(codeMcpServers.projectId, projectId), eq(codeMcpServers.id, serverId)));
    if (!server) return { ok: false, reason: "not_found" };
    if (choice.link === "manual") {
      const [holder] = await tx
        .select({
          server: codeMcpServers,
          link: codeMcpServerLinks,
          repository: projectRepositories.fullName,
        })
        .from(codeMcpServerLinks)
        .innerJoin(codeMcpServers, eq(codeMcpServers.id, codeMcpServerLinks.serverId))
        .leftJoin(
          projectRepositories,
          and(
            eq(projectRepositories.projectId, codeMcpServers.projectId),
            eq(projectRepositories.repositoryId, codeMcpServers.repositoryId),
          ),
        )
        .where(
          and(
            eq(codeMcpServerLinks.projectId, projectId),
            eq(codeMcpServerLinks.serverKey, choice.serverKey),
          ),
        );
      if (!holder && !known.includes(choice.serverKey)) return { ok: false, reason: "unknown_key" };
      if (holder && holder.server.id !== serverId) {
        // A person's link stays while its server is there. The rest give the key away.
        const stays =
          holder.link.source === "manual" &&
          holder.repository !== null &&
          holder.server.status === "detected";
        if (stays) return { ok: false, reason: "key_taken", by: nameOf(holder) };
        await tx
          .delete(codeMcpServerLinks)
          .where(eq(codeMcpServerLinks.serverId, holder.server.id));
      }
    }
    await tx.delete(codeMcpServerLinks).where(
      and(
        eq(codeMcpServerLinks.serverId, serverId),
        // An automatic link stays with `auto`: the scoring keeps it while its server is quiet.
        choice.link === "auto" ? eq(codeMcpServerLinks.source, "manual") : undefined,
      ),
    );
    if (choice.link !== "auto") {
      await tx.insert(codeMcpServerLinks).values({
        serverId,
        projectId,
        serverKey: choice.link === "manual" ? choice.serverKey : null,
        source: "manual",
        confidence: 1,
        decidedAt: now,
      });
    }
    return { ok: true };
  });
  if (result.ok) await scoreAgain(projectId, now, db);
  return result;
}

/** The choice is stored: when the scoring fails now, the hourly step does it. */
async function scoreAgain(projectId: string, now: Date, db: StoreDb): Promise<void> {
  try {
    await linkMcpServers(projectId, { ...codeMcpServerLinkStore(db), now: () => now });
  } catch (error) {
    getLogger("repositories/code-mcp-servers").warn(
      { project_id: projectId, err: error },
      "MCP servers not scored after a change of a link",
    );
  }
}

async function knownServerKeys(projectId: string, now: Date): Promise<string[]> {
  const since = new Date(now.getTime() - KEY_WINDOW_MS);
  return chProvidedServerKeys(await telemetryReadClient(), projectId, since, MAX_KEYS);
}

type Row = {
  server: typeof codeMcpServers.$inferSelect;
  repository: string | null;
  link: typeof codeMcpServerLinks.$inferSelect | null;
};

function nameOf({ server, repository }: Pick<Row, "server" | "repository">): string {
  return labelOf({ ...server, repository });
}

function viewOf(row: Row): CodeMcpServerView {
  const { server, repository, link } = row;
  return {
    id: server.id,
    repositoryId: server.repositoryId,
    repository,
    folder: server.folder,
    language: server.language,
    entryPoint: server.entryPoint,
    name: nameOf(row),
    codeName: server.name,
    framework: server.framework,
    transports: server.transports,
    tools: server.tools,
    moreTools: server.dynamicTools,
    dockerfilePath: server.dockerfilePath,
    status: server.status,
    detectedAtSha: server.detectedAtSha,
    detectedAt: server.detectedAt.toISOString(),
    link: link
      ? {
          serverKey: link.serverKey,
          source: link.source,
          confidence: link.confidence,
          reasons: link.reasons,
        }
      : null,
    unlinked: link ? null : server.unlinked,
  };
}
