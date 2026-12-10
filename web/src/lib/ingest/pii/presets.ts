import { isPiiType, PII_TYPES, type PiiPreset, type PiiType } from "@/lib/ingest/pii/catalogue";
import { compileCustomRules, type PiiCustomRule } from "@/lib/ingest/pii/custom-rules";
import type { MaskStyle, PiiPolicy } from "@/lib/ingest/pii/types";

/**
 * One template, and a project's own switches on top of it. Safe for the browser.
 *
 * The template holds every type Ratel can find. A project stores only the types it switched
 * against it (`overrides`), so a type that a later version adds reaches the project without a
 * migration.
 */

export type PiiOverrides = Partial<Record<PiiType, boolean>>;

export interface PiiSelection {
  preset: PiiPreset;
  overrides: PiiOverrides;
}

/** The template: every type, in list order. */
const TEMPLATE: readonly PiiType[] = PII_TYPES.map((type) => type.id);

/** The types a project identifies: the template, with its own switches on top. */
export function selectedTypes({ overrides }: PiiSelection): Set<PiiType> {
  const types = new Set(TEMPLATE);
  for (const [type, on] of Object.entries(overrides)) {
    if (!isPiiType(type)) continue;
    if (on) types.add(type);
    else types.delete(type);
  }
  return types;
}

/** The switches that make `types` out of the template: only the types that differ from it. */
export function overridesFor(_preset: PiiPreset, types: ReadonlySet<PiiType>): PiiOverrides {
  const base = new Set(TEMPLATE);
  const overrides: PiiOverrides = {};
  for (const { id } of PII_TYPES) {
    if (types.has(id) !== base.has(id)) overrides[id] = types.has(id);
  }
  return overrides;
}

/**
 * What the pipeline needs of a project's choice. Strict mode (a digit-only ID counts on its check
 * digit alone, with no word that says what it is) is not offered: on real data it was right 0 of
 * 46 times. The evaluation still measures it (`pii:eval --strict`).
 */
export function policyOf(
  selection: PiiSelection & { maskStyle: MaskStyle; rules?: readonly PiiCustomRule[] },
  salt: string | null,
): PiiPolicy {
  return {
    types: selectedTypes(selection),
    strict: false,
    style: selection.maskStyle,
    salt,
    custom: compileCustomRules(selection.rules ?? []),
  };
}
