import {
  chooseServerLinks,
  type ServerKeyProfile,
  type ServerLinkChoice,
  type ServerProfile,
} from "./domain/score";

/**
 * Links each MCP server of a project's code to its server key: the scoring of `domain/score.ts`
 * over the provided servers of the last 7 days. It runs after each detection, after a person
 * changes a link, and each hour for the projects with a server that has no link yet. A manual link
 * is never replaced, and its key goes to no other server.
 */

const OBSERVATION_WINDOW_MS = 7 * 24 * 60 * 60_000;

export type LinkServersDeps = {
  /** The servers that the last detection found, of the repositories the project links. */
  servers(projectId: string): Promise<ServerProfile[]>;
  serverKeys(projectId: string, since: Date): Promise<ServerKeyProfile[]>;
  /**
   * Reads the servers and the manual links under the project's lock, and writes what `choose` makes
   * of them: a scoring that waited never writes over a newer one with older servers.
   */
  save(
    projectId: string,
    choose: (now: {
      servers: readonly ServerProfile[];
      manual: { servers: ReadonlySet<string>; keys: ReadonlySet<string> };
    }) => ServerLinkChoice,
    observed: ReadonlySet<string>,
    now: Date,
  ): Promise<{ linked: number }>;
  now(): Date;
};

export async function linkMcpServers(
  projectId: string,
  deps: LinkServersDeps,
): Promise<{ linked: number }> {
  // No server, no read of the traces.
  if ((await deps.servers(projectId)).length === 0) return { linked: 0 };
  const now = deps.now();
  const keys = await deps.serverKeys(projectId, new Date(now.getTime() - OBSERVATION_WINDOW_MS));
  return deps.save(
    projectId,
    ({ servers, manual }) =>
      chooseServerLinks(
        servers.filter((server) => !manual.servers.has(server.id)),
        keys,
        manual.keys,
      ),
    new Set(keys.map((key) => key.serverKey)),
    now,
  );
}
