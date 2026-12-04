import {
  isPiiType,
  PII_PRESETS,
  PII_TYPES,
  type PiiPreset,
  type PiiType,
} from "@/lib/ingest/pii/catalogue";
import { compileCustomRules, type PiiCustomRule } from "@/lib/ingest/pii/custom-rules";
import type { MaskStyle, PiiPolicy } from "@/lib/ingest/pii/types";

/**
 * The presets, and a project's own switches on top of one. Safe for the browser.
 *
 * - Relax: what nobody needs to read to debug an agent. Secrets, payment data, government IDs.
 * - Strict: everything. Relax, and emails, phones, names, addresses, birth dates, IP addresses,
 *   coordinates, devices and cities; a digit-only ID counts on its check digit alone, without a
 *   context word.
 * - Custom: no type to start with; the project picks every one.
 *
 * A project stores its preset and only the types it switched against it (`overrides`), so a type
 * that a later version adds to a preset reaches the project without a migration.
 */

export type PiiOverrides = Partial<Record<PiiType, boolean>>;

export interface PiiSelection {
  preset: PiiPreset;
  overrides: PiiOverrides;
}

const RANK: Record<PiiPreset, number> = { custom: -1, relaxed: 0, strict: 1 };

export const PRESET_LABELS: Record<PiiPreset, string> = {
  relaxed: "Relax",
  strict: "Strict",
  custom: "Custom",
};

export function isPiiPreset(value: unknown): value is PiiPreset {
  return typeof value === "string" && (PII_PRESETS as readonly string[]).includes(value);
}

/** The types a preset holds, in list order. */
export function presetTypes(preset: PiiPreset): PiiType[] {
  return PII_TYPES.filter((type) => RANK[type.since] <= RANK[preset]).map((type) => type.id);
}

/** The types a project identifies: its preset, with its own switches on top. */
export function selectedTypes({ preset, overrides }: PiiSelection): Set<PiiType> {
  const types = new Set(presetTypes(preset));
  for (const [type, on] of Object.entries(overrides)) {
    if (!isPiiType(type)) continue;
    if (on) types.add(type);
    else types.delete(type);
  }
  return types;
}

/** The switches that make `types` out of `preset`: only the types that differ from it. */
export function overridesFor(preset: PiiPreset, types: ReadonlySet<PiiType>): PiiOverrides {
  const base = new Set(presetTypes(preset));
  const overrides: PiiOverrides = {};
  for (const { id } of PII_TYPES) {
    if (types.has(id) !== base.has(id)) overrides[id] = types.has(id);
  }
  return overrides;
}

export function isCustom(selection: PiiSelection): boolean {
  return Object.keys(overridesFor(selection.preset, selectedTypes(selection))).length > 0;
}

/** What the pipeline needs of a project's choice. */
export function policyOf(
  selection: PiiSelection & { maskStyle: MaskStyle; rules?: readonly PiiCustomRule[] },
  salt: string,
): PiiPolicy {
  return {
    types: selectedTypes(selection),
    strict: selection.preset === "strict",
    style: selection.maskStyle,
    salt,
    custom: compileCustomRules(selection.rules ?? []),
  };
}
