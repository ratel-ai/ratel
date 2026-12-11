import { mappedKeyProblem } from "./concepts";

/**
 * The `decision` concept (ADR-0026): the attribute keys a project sends its own decisions under,
 * when it does not send `ratel.decision.*`. As each mapping, it names keys and nothing more.
 *
 * `ingest/decisions` applies it to the stored spans at each view. So a change takes effect at once,
 * on the stored traces too.
 */

/** What a key can hold, in the order the surfaces list it. */
export const DECISION_FIELDS = [
  "input",
  "kept",
  "removed",
  "unsure",
  "threshold",
  "duration_ms",
  "skipped",
  "timeout",
  "error",
] as const;
export type DecisionField = (typeof DECISION_FIELDS)[number];

/** The fields that show a decision took place: one of them is needed. */
export const DECISION_EVIDENCE = [
  "input",
  "kept",
  "removed",
  "unsure",
  "skipped",
  "timeout",
  "error",
] as const satisfies readonly DecisionField[];

export interface DecisionMapping {
  /** How the surfaces call it, and what a change of the mapping finds it by. */
  name: string;
  fields: Readonly<Partial<Record<DecisionField, string>>>;
  /** Where a decision with no start goes: after the turn's call of this tool. */
  afterTool: string | null;
}

/** The most decisions that a project maps. */
export const MAX_DECISION_MAPPINGS = 5;
const MAX_NAME = 60;
const MAX_TOOL = 200;

export function parseDecisionMapping(raw: {
  name: string;
  fields: Readonly<Partial<Record<DecisionField, string>>>;
  afterTool?: string | null;
}): { ok: true; mapping: DecisionMapping } | { ok: false; error: string } {
  const refuse = (error: string) => ({ ok: false, error }) as const;
  const name = raw.name.trim();
  if (!name || name.length > MAX_NAME || /[\p{Cc}]/u.test(name))
    return refuse(`Give the decision a name of 1 to ${MAX_NAME} characters, on one line.`);
  const fields: Partial<Record<DecisionField, string>> = {};
  for (const field of DECISION_FIELDS) {
    const key = raw.fields[field]?.trim();
    if (key === undefined) continue;
    const problem = mappedKeyProblem(key, "a number or a code of the decision");
    if (problem) return refuse(problem);
    if (Object.values(fields).includes(key)) return refuse(`The key ${key} is there two times.`);
    fields[field] = key;
  }
  if (!DECISION_EVIDENCE.some((field) => fields[field]))
    return refuse(
      `Map at least one of ${DECISION_EVIDENCE.join(", ")}. Without it, nothing shows that a decision took place.`,
    );
  const afterTool = raw.afterTool?.trim() || null;
  if (afterTool && afterTool.length > MAX_TOOL)
    return refuse(`A tool name has at most ${MAX_TOOL} characters.`);
  return { ok: true, mapping: { name, fields, afterTool } };
}

/** The keys of a mapping, in the order of {@link DECISION_FIELDS}. */
export function decisionKeys(mapping: DecisionMapping): { field: DecisionField; key: string }[] {
  return DECISION_FIELDS.flatMap((field) => {
    const key = mapping.fields[field];
    return key ? [{ field, key }] : [];
  });
}

/** The keys that a span needs one of to hold the decision. */
export function evidenceKeys(mappings: readonly DecisionMapping[]): string[] {
  const keys = mappings.flatMap((mapping) =>
    DECISION_EVIDENCE.flatMap((field) => mapping.fields[field] ?? []),
  );
  return [...new Set(keys)];
}
