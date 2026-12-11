import { type AttributeConcept, type AttributeMappings, parseMappedKeys } from "./concepts";
import { type DecisionMapping, MAX_DECISION_MAPPINGS, parseDecisionMapping } from "./decision";

/**
 * Set or remove the attribute keys a project sends a concept under: what `change_attribute_mapping`
 * calls. An organization admin, outside a support session. Nothing here reads or writes a stored
 * trace: a session change is for the traces that arrive later, and a decision is read from the
 * stored spans at each view.
 */

export type AttributeMappingChange =
  | { action: "set"; concept: "session"; keys: readonly string[] }
  | { action: "remove"; concept: "session" }
  /** Adds the decision, or replaces the one of the same name. */
  | { action: "set"; concept: "decision"; decision: Parameters<typeof parseDecisionMapping>[0] }
  | { action: "remove"; concept: "decision"; name: string };

export type AttributeMappingResult =
  | { ok: true; mappings: AttributeMappings; previous: AttributeMappings }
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
  saveSession(projectId: string, keys: readonly string[]): Promise<void>;
  saveDecisions(projectId: string, decisions: readonly DecisionMapping[]): Promise<void>;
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

export async function changeAttributeMapping(
  projectId: string,
  change: AttributeMappingChange,
  deps: AttributeMappingActionDeps,
): Promise<AttributeMappingResult> {
  const scope = await deps.findProjectScope(projectId);
  if (!scope || scope.role !== "admin") return refuse("forbidden", ADMINS_ONLY);
  if (await deps.isRestricted())
    return refuse("forbidden", "A support session cannot change settings.");
  const id = scope.project.id;
  const { action, concept } = change;
  const previous = await deps.load(id);
  const next = applyChange(previous, change);
  if (!next.ok) return refuse("invalid", next.error);
  const { mappings } = next;
  const of = (value: AttributeMappings) => JSON.stringify(value[concept] ?? []);
  // The same mapping: no write, no event.
  if (of(mappings) === of(previous)) return { ok: true, mappings, previous };
  if (concept === "session" && mappings.session) await deps.saveSession(id, mappings.session);
  else if (concept === "decision" && mappings.decision)
    await deps.saveDecisions(id, mappings.decision);
  else await deps.remove(id, concept);
  await deps.observe({
    project_id: id,
    organization_id: scope.organization.id,
    field: "attribute_mappings",
    action,
    concept,
  });
  return { ok: true, mappings, previous };
}

/** The mappings after the change, or why it cannot be. Pure. */
function applyChange(
  { session, decision }: AttributeMappings,
  change: AttributeMappingChange,
): { ok: true; mappings: AttributeMappings } | { ok: false; error: string } {
  if (change.concept === "session") {
    const others = decision ? { decision } : {};
    if (change.action === "remove") return { ok: true, mappings: others };
    const parsed = parseMappedKeys(change.keys);
    return parsed.ok ? { ok: true, mappings: { ...others, session: parsed.keys } } : parsed;
  }
  const others = session ? { session } : {};
  const current = decision ?? [];
  const withDecisions = (decisions: readonly DecisionMapping[]) => ({
    ok: true as const,
    mappings: { ...others, ...(decisions.length > 0 ? { decision: decisions } : {}) },
  });
  if (change.action === "remove") {
    const name = change.name.trim();
    const kept = current.filter((item) => item.name !== name);
    if (kept.length === current.length)
      return { ok: false, error: `No decision mapping has the name ${JSON.stringify(name)}.` };
    return withDecisions(kept);
  }
  const parsed = parseDecisionMapping(change.decision);
  if (!parsed.ok) return parsed;
  const { mapping } = parsed;
  if (current.some((item) => item.name === mapping.name))
    return withDecisions(current.map((item) => (item.name === mapping.name ? mapping : item)));
  if (current.length >= MAX_DECISION_MAPPINGS)
    return { ok: false, error: `A project maps at most ${MAX_DECISION_MAPPINGS} decisions.` };
  return withDecisions([...current, mapping]);
}

function refuse(reason: "forbidden" | "invalid", error: string): AttributeMappingResult {
  return { ok: false, reason, error };
}
