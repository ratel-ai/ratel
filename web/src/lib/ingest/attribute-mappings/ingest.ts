import type { AttributeMappings } from "./concepts";
import { loadAttributeMappings } from "./store";

/** How long a process keeps a project's mappings: a change takes effect within it. */
export const MAPPINGS_MS = 60_000;

export interface AttributeMappingIngestDeps {
  load(projectId: string): Promise<AttributeMappings>;
  now(): number;
}

/**
 * What every path that stores spans takes. One for all, so that a process keeps one cache and reads
 * a project's mappings at most once a minute.
 */
export const attributeMappingIngest = createAttributeMappingIngest({
  load: (projectId) => loadAttributeMappings(projectId),
  now: Date.now,
});

export function createAttributeMappingIngest(deps: AttributeMappingIngestDeps) {
  const kept = new Map<string, { mappings: AttributeMappings; at: number }>();

  return { mappings };

  /** The project's mappings. Throws when the read fails: ingest then uses the standard keys. */
  async function mappings(projectId: string): Promise<AttributeMappings> {
    const now = deps.now();
    const known = kept.get(projectId);
    if (known && now - known.at < MAPPINGS_MS) return known.mappings;
    const loaded = await deps.load(projectId);
    kept.set(projectId, { mappings: loaded, at: now });
    return loaded;
  }
}
