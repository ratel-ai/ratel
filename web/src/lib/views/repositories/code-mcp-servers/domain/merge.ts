import type { Language } from "../../code-agents/domain/frameworks";
import type { DetectedServer } from "./find-servers";

/**
 * How a detection meets the servers it found before (no I/O). A server is the same one at the same
 * entry point. A server whose file moved keeps its row, and the link a person chose, when it is the
 * only one with that name or with most of the same tools. A server no longer found is `missing`.
 */

export type StoredServer = {
  id: string;
  folder: string;
  language: Language;
  entryPoint: string;
  name: string | null;
  /** The names of the tools it registers. */
  tools: readonly string[];
};

export type ServerWrite = {
  /** The stored row it updates; null for a new server. */
  id: string | null;
  server: DetectedServer;
};

export function planServers(
  stored: readonly StoredServer[],
  detected: readonly DetectedServer[],
): { save: ServerWrite[]; missing: string[] } {
  const rows = new Map<DetectedServer, StoredServer>();
  const left = new Set(stored);
  const match = (server: DetectedServer, row: StoredServer) => {
    rows.set(server, row);
    left.delete(row);
  };
  for (const server of detected) {
    const row = stored.find((one) => placeOf(one) === placeOf(server));
    if (row) match(server, row);
  }
  for (const same of [sameName, sameTools]) {
    const moved = detected.filter((server) => !rows.has(server));
    for (const server of moved) {
      const candidates = [...left].filter((row) => same(row, server));
      const rivals = moved.filter((other) => candidates.some((row) => same(row, other)));
      if (candidates.length === 1 && rivals.length === 1) match(server, candidates[0]);
    }
  }
  return {
    save: detected.map((server) => ({ id: rows.get(server)?.id ?? null, server })),
    missing: [...left].map((row) => row.id),
  };
}

function placeOf(server: { language: Language; folder: string; entryPoint: string }): string {
  return JSON.stringify([server.language, server.folder, server.entryPoint]);
}

function sameName(row: StoredServer, server: DetectedServer): boolean {
  return row.language === server.language && row.name !== null && row.name === server.name;
}

/** At least half of the tools of both, and two servers with different names are not the same. */
function sameTools(row: StoredServer, server: DetectedServer): boolean {
  if (row.language !== server.language) return false;
  if (row.name !== null && server.name !== null) return false;
  const names = new Set(server.tools.map((tool) => tool.name));
  const both = row.tools.filter((tool) => names.has(tool)).length;
  return both > 0 && both * 2 >= Math.max(row.tools.length, names.size);
}
