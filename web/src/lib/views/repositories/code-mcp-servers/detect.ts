import { getLogger } from "@/lib/platform/logger";
import { failure } from "../code-agents/detect";
import type { TreeFile } from "../code-agents/domain/candidates";
import { SCAN_LIMITS } from "../code-agents/domain/candidates";
import type { RepositorySnapshot } from "../github/read";
import { sourceDigester } from "./domain/digest";
import { findServers, MAX_SERVERS } from "./domain/find-servers";
import { planServers, type ServerWrite, type StoredServer } from "./domain/merge";

/**
 * Finds the MCP servers that a linked repository provides at one commit, and stores them. It reads
 * every source of the repository's tarball one time, with static rules and no model call, and keeps
 * only a digest of each file. It never throws: the agents of the same job are already stored.
 */

export type ServerDetection = {
  /** The entry point of each server found. */
  found: string[];
  missing: number;
  /** Why the code was not read; nothing is stored then. */
  error: string | null;
};

export interface CodeMcpServerStore {
  /** Every stored server of the repository, missing ones too. */
  list(projectId: string, repositoryId: number): Promise<StoredServer[]>;
  save(
    at: { projectId: string; repositoryId: number; sha: string; now: Date },
    servers: readonly ServerWrite[],
    missing: readonly string[],
  ): Promise<void>;
}

const log = getLogger("repositories/code-mcp-servers");

export async function detectMcpServers(
  input: { projectId: string; repositoryId: number; snapshot: RepositorySnapshot },
  deps: { store: CodeMcpServerStore; now(): Date },
): Promise<ServerDetection> {
  const { projectId, repositoryId, snapshot } = input;
  const what = "the code was not searched for MCP servers";
  try {
    if (!snapshot.readFiles) return { found: [], missing: 0, error: `${what}: no download` };
    const files: TreeFile[] = snapshot.tree
      .filter((entry) => entry.type === "file")
      .map(({ path, size }) => ({ path, size }));
    const digester = sourceDigester(files);
    await snapshot.readFiles({
      keep: digester.keep,
      maxFileBytes: SCAN_LIMITS.fileBytes,
      accept(text, path) {
        digester.read(path, text);
        return false;
      },
    });
    const servers = findServers(files, digester.result());
    const plan = planServers(await deps.store.list(projectId, repositoryId), servers);
    // A cut tree or a full list does not show every server: none is marked missing then.
    const complete = !snapshot.truncated && servers.length < MAX_SERVERS;
    const missing = complete ? plan.missing : [];
    await deps.store.save(
      { projectId, repositoryId, sha: snapshot.sha, now: deps.now() },
      plan.save,
      missing,
    );
    return {
      found: servers.map((server) => server.entryPoint),
      missing: missing.length,
      error: null,
    };
  } catch (error) {
    log.warn({ project_id: projectId, repository_id: repositoryId, err: error }, what);
    return { found: [], missing: 0, error: failure(what, error) };
  }
}
