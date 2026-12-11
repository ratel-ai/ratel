import { getLogger, type LogError } from "@/lib/platform/logger";
import type { AttributeMappings } from "./concepts";
import { loadAttributeMappings } from "./store";

/** How long a process keeps a project's mappings: a change takes effect within it. */
export const MAPPINGS_MS = 60_000;
/** How soon a process that knows a project's mappings reads them again after a failed read. */
export const RETRY_MS = 5_000;

const logger = getLogger("ingest/attribute-mappings");

export interface AttributeMappingIngestDeps {
  load(projectId: string): Promise<AttributeMappings>;
  now(): number;
  logError: LogError;
}

/**
 * What every path that stores spans takes. One for all, so that a process keeps one cache and reads
 * a project's mappings at most once a minute.
 */
export const attributeMappingIngest = createAttributeMappingIngest({
  load: (projectId) => loadAttributeMappings(projectId),
  now: Date.now,
  logError: (message, error, fields) => logger.error({ ...fields, err: error }, message),
});

export function createAttributeMappingIngest(deps: AttributeMappingIngestDeps) {
  const kept = new Map<string, { mappings: AttributeMappings; readAgainAt: number }>();

  return { mappings };

  /**
   * The project's mappings. A stored trace is never rebuilt, so a failed read keeps the last known
   * mapping and tries again after {@link RETRY_MS}. Throws only when the process knows none: ingest
   * then uses the standard keys.
   */
  async function mappings(projectId: string): Promise<AttributeMappings> {
    const now = deps.now();
    const known = kept.get(projectId);
    if (known) {
      if (now < known.readAgainAt) return known.mappings;
      // Claimed before the read, so that the exports of an outage, or of a slow read, share one.
      known.readAgainAt = now + RETRY_MS;
    }
    try {
      const loaded = await deps.load(projectId);
      kept.set(projectId, { mappings: loaded, readAgainAt: now + MAPPINGS_MS });
      return loaded;
    } catch (err) {
      if (!known) throw err;
      deps.logError("attribute mapping read failed: the last known mapping stays", err, {
        project_id: projectId,
      });
      return known.mappings;
    }
  }
}
