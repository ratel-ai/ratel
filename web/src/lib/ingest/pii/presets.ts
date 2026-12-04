import {
  isPiiType,
  LEGACY_PRESETS,
  type LegacyPreset,
  PII_PRESETS,
  PII_TYPES,
  type PiiPreset,
  type PiiType,
} from "@/lib/ingest/pii/catalogue";
import { compileCustomRules, type PiiCustomRule } from "@/lib/ingest/pii/custom-rules";
import type { MaskStyle, PiiPolicy } from "@/lib/ingest/pii/types";

/**
 * One template, and a project's own switches on top of it. Safe for the browser.
 *
 * The template holds every type Ratel can find. A project stores only the types it switched
 * against it (`overrides`), so a type that a later version adds reaches the project without a
 * migration.
 *
 * Earlier drafts had presets (Relax, Strict, Custom). A row that names one is read as the template
 * with the same types (`settingsOfRow`).
 */

export type PiiOverrides = Partial<Record<PiiType, boolean>>;

export interface PiiSelection {
  preset: PiiPreset;
  overrides: PiiOverrides;
}

type AnyPreset = PiiPreset | LegacyPreset;

const LEGACY_RANK: Record<LegacyPreset, number> = { custom: -1, relaxed: 0, strict: 1 };

export function isPiiPreset(value: unknown): value is PiiPreset {
  return typeof value === "string" && (PII_PRESETS as readonly string[]).includes(value);
}

export function isLegacyPreset(value: unknown): value is LegacyPreset {
  return typeof value === "string" && (LEGACY_PRESETS as readonly string[]).includes(value);
}

/** The types a preset holds, in list order: every type for the template. */
export function presetTypes(preset: AnyPreset): PiiType[] {
  if (isPiiPreset(preset)) return PII_TYPES.map((type) => type.id);
  return PII_TYPES.filter((type) => LEGACY_RANK[type.since] <= LEGACY_RANK[preset]).map(
    (type) => type.id,
  );
}

/** The types a project identifies: the template, with its own switches on top. */
export function selectedTypes({
  preset,
  overrides,
}: {
  preset: AnyPreset;
  overrides: PiiOverrides;
}): Set<PiiType> {
  const types = new Set(presetTypes(preset));
  for (const [type, on] of Object.entries(overrides)) {
    if (!isPiiType(type)) continue;
    if (on) types.add(type);
    else types.delete(type);
  }
  return types;
}

/** The switches that make `types` out of `preset`: only the types that differ from it. */
export function overridesFor(preset: AnyPreset, types: ReadonlySet<PiiType>): PiiOverrides {
  const base = new Set(presetTypes(preset));
  const overrides: PiiOverrides = {};
  for (const { id } of PII_TYPES) {
    if (types.has(id) !== base.has(id)) overrides[id] = types.has(id);
  }
  return overrides;
}

/** Whether a project switched anything against the template. */
export function isCustom(selection: PiiSelection): boolean {
  return Object.keys(overridesFor(selection.preset, selectedTypes(selection))).length > 0;
}

/**
 * What the pipeline needs of a project's choice. Strict mode (a digit-only ID counts on its check
 * digit alone, with no word that says what it is) is not offered: on real data it was right 0 of
 * 46 times. The evaluation still measures it (`pii:eval --strict`).
 */
export function policyOf(
  selection: PiiSelection & { maskStyle: MaskStyle; rules?: readonly PiiCustomRule[] },
  salt: string,
): PiiPolicy {
  return {
    types: selectedTypes(selection),
    strict: false,
    style: selection.maskStyle,
    salt,
    custom: compileCustomRules(selection.rules ?? []),
  };
}
