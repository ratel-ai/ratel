import { type AttributeConcept, type AttributeMappings, parseMappedKeys } from "./concepts";

/**
 * Set or remove the attribute keys a project sends a concept under: what `change_attribute_mapping`
 * calls. An organization admin, outside a support session. Only the traces that arrive later
 * change: nothing here reads or writes a stored trace.
 */

export type AttributeMappingChange =
  | { action: "set"; concept: AttributeConcept; keys: readonly string[] }
  | { action: "remove"; concept: AttributeConcept };

export type AttributeMappingResult =
  | { ok: true; keys: readonly string[]; previousKeys: readonly string[] }
  | { ok: false; reason: "forbidden" | "invalid"; error: string };

export interface AttributeMappingActionDeps {
  findProjectScope(projectId: string): Promise<{
    project: { id: string };
    organization: { id: string };
    role: string | null;
  } | null>;
  /** An admin support session may look but not change. */
  isRestricted(): Promise<boolean>;
  load(projectId: string): Promise<AttributeMappings>;
  save(projectId: string, concept: AttributeConcept, keys: readonly string[]): Promise<void>;
  remove(projectId: string, concept: AttributeConcept): Promise<void>;
  observe(fields: {
    project_id: string;
    organization_id: string;
    field: "attribute_mappings";
    action: AttributeMappingChange["action"];
    concept: AttributeConcept;
  }): Promise<void>;
}

export const ADMINS_ONLY = "Only organization admins can change an attribute mapping.";
const NO_KEYS = { ok: true, keys: [] as string[] } as const;

export async function changeAttributeMapping(
  projectId: string,
  change: AttributeMappingChange,
  deps: AttributeMappingActionDeps,
): Promise<AttributeMappingResult> {
  const scope = await deps.findProjectScope(projectId);
  if (!scope || scope.role !== "admin") return refuse("forbidden", ADMINS_ONLY);
  if (await deps.isRestricted())
    return refuse("forbidden", "A support session cannot change settings.");
  const parsed = change.action === "set" ? parseMappedKeys(change.keys) : NO_KEYS;
  if (!parsed.ok) return refuse("invalid", parsed.error);
  const { keys } = parsed;
  const { concept } = change;
  const id = scope.project.id;
  const previousKeys = (await deps.load(id))[concept] ?? [];
  // The same keys in the same order: no write, no event.
  if (keys.join() === previousKeys.join()) return { ok: true, keys, previousKeys };
  if (keys.length > 0) await deps.save(id, concept, keys);
  else await deps.remove(id, concept);
  await deps.observe({
    project_id: id,
    organization_id: scope.organization.id,
    field: "attribute_mappings",
    action: change.action,
    concept,
  });
  return { ok: true, keys, previousKeys };
}

function refuse(reason: "forbidden" | "invalid", error: string): AttributeMappingResult {
  return { ok: false, reason, error };
}
