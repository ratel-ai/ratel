import { getLogger } from "@/lib/platform/logger";
import { failure } from "../code-agents/detect";
import type { TreeFile } from "../code-agents/domain/candidates";
import { SCAN_LIMITS } from "../code-agents/domain/candidates";
import { isDockerfile, isIgnored, isSecretPath } from "../code-agents/domain/paths";
import type { RepositorySnapshot } from "../github/read";
import { sourceDigester } from "./domain/digest";
import { type DockerfileFacts, indexFiles, readDockerfile } from "./domain/dockerfile";
import { findServers, MAX_SERVERS } from "./domain/find-servers";
import { planServers, type ServerWrite, type StoredServer } from "./domain/merge";

/**
 * Finds the MCP servers that a linked repository provides at one commit, and stores them. It reads
 * every source and each Dockerfile of the repository's tarball one time, with static rules and no
 * model call, and keeps only a digest of each file. It never throws: the agents of the same job are already stored.
 */

/** The most Dockerfiles that one detection reads. */
const MAX_READ_DOCKERFILES = 200;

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
    const index = indexFiles(files.map(({ path }) => path));
    const isBuild = (path: string) => isDockerfile(path) && !isIgnored(path) && !isSecretPath(path);
    const dockerfiles: DockerfileFacts[] = [];
    await snapshot.readFiles({
      keep: (path) => digester.keep(path) || isBuild(path),
      maxFileBytes: SCAN_LIMITS.fileBytes,
      accept(text, path) {
        if (isBuild(path)) {
          if (dockerfiles.length < MAX_READ_DOCKERFILES) {
            dockerfiles.push(readDockerfile(path, text, index));
          }
        } else digester.read(path, text);
        return false;
      },
    });
    const servers = findServers(files, digester.result(), dockerfiles);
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
