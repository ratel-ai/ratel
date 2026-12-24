/**
 * What the last detection of a repository did, from its `repository_detect` job, so Settings >
 * Repositories can say that Ratel is reading the code, what it read, or that it failed. Pure:
 * `service.ts` reads the rows.
 */
export type DetectionStatus =
  | { state: "queued" }
  | { state: "running" }
  | {
      state: "done";
      sha: string;
      found: number;
      at: string;
      /** What the detection could not read: a failed key search, or agents with no model facts. */
      problem?: string;
      /** The MCP servers it found, and what it could not read of them; absent when it did not look. */
      mcpServers?: { found: number; problem?: string };
    }
  | { state: "skipped"; reason: string; at: string }
  | { state: "failed"; at: string };

/** The columns of a `jobs` row that the status reads. */
export type DetectionJobRow = {
  status: string;
  result: unknown;
  finishedAt: Date | null;
};

/** The status of one job row; null for a row it cannot read. */
export function toDetectionStatus(row: DetectionJobRow): DetectionStatus | null {
  if (row.status === "queued" || row.status === "running") return { state: row.status };
  const at = (row.finishedAt ?? new Date(0)).toISOString();
  if (row.status === "error") return { state: "failed", at };
  if (row.status !== "done") return null;
  const result = row.result as {
    sha?: unknown;
    found?: unknown;
    skipped?: unknown;
    factsErrors?: unknown;
    keySearchError?: unknown;
    mcpServers?: unknown;
  } | null;
  if (typeof result?.skipped === "string") return { state: "skipped", reason: result.skipped, at };
  if (typeof result?.sha === "string" && Array.isArray(result.found)) {
    const problem = problemOf(result.keySearchError, result.factsErrors);
    const mcpServers = serversOf(result.mcpServers);
    return {
      state: "done",
      sha: result.sha,
      found: result.found.length,
      at,
      ...(problem ? { problem } : {}),
      ...(mcpServers ? { mcpServers } : {}),
    };
  }
  return null;
}

/** The newest readable status of each repository, from rows newest first. */
export function latestByRepository(
  rows: ReadonlyArray<DetectionJobRow & { payload: unknown }>,
): Record<number, DetectionStatus> {
  const out: Record<number, DetectionStatus> = {};
  for (const row of rows) {
    const repositoryId = (row.payload as { repositoryId?: unknown } | null)?.repositoryId;
    if (typeof repositoryId !== "number" || repositoryId in out) continue;
    const status = toDetectionStatus(row);
    if (status) out[repositoryId] = status;
  }
  return out;
}

/** The failed key search first, else how many agents lack model facts and the first error. */
function problemOf(keySearchError: unknown, factsErrors: unknown): string | null {
  if (typeof keySearchError === "string" && keySearchError) return keySearchError;
  const errors = Array.isArray(factsErrors)
    ? factsErrors.filter((e): e is { error: string } => typeof e?.error === "string")
    : [];
  if (errors.length === 0) return null;
  const agents = errors.length === 1 ? "1 agent has" : `${errors.length} agents have`;
  return `${agents} no model, prompts or tools: ${errors[0].error}`;
}

function serversOf(result: unknown): { found: number; problem?: string } | null {
  const { found, error } = (result ?? {}) as { found?: unknown; error?: unknown };
  if (!Array.isArray(found)) return null;
  return { found: found.length, ...(typeof error === "string" ? { problem: error } : {}) };
}
