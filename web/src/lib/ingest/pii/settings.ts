import { z } from "zod";
import { isPiiType, PII_PRESETS, type PiiPreset } from "@/lib/ingest/pii/catalogue";
import {
  checkCustomRules,
  type PiiCustomRule,
  readCustomRules,
} from "@/lib/ingest/pii/custom-rules";
import { overridesFor, type PiiOverrides, selectedTypes } from "@/lib/ingest/pii/presets";
import type { MaskStyle } from "@/lib/ingest/pii/types";

/**
 * The mask styles a project can choose: the page offers labels only. Ingest can mask the other
 * styles (`MASK_STYLES`), but a choice the page cannot show is not saved, and a stored one is
 * read as a label, so that ingest masks as the page shows.
 */
const OFFERED_MASK_STYLES = ["label"] as const satisfies readonly MaskStyle[];

/**
 * What a project chose for PII Redaction. Safe for the browser.
 *
 * `overrides` holds only the types the project switched against the template, so a type that a
 * later version adds reaches the project without a migration. `rules` are the project's own
 * (`custom-rules.ts`).
 */
export interface PiiSettings {
  enabled: boolean;
  preset: PiiPreset;
  overrides: PiiOverrides;
  maskStyle: MaskStyle;
  rules: PiiCustomRule[];
}

/** A project with no row: nothing is redacted. */
export const DEFAULT_PII_SETTINGS: PiiSettings = {
  enabled: false,
  preset: "standard",
  overrides: {},
  maskStyle: "label",
  rules: [],
};

const schema = z.strictObject({
  enabled: z.boolean(),
  preset: z.enum(PII_PRESETS).default("standard"),
  overrides: z.record(z.string(), z.boolean()),
  maskStyle: z.enum(OFFERED_MASK_STYLES),
  /** Checked by `checkCustomRules`, which says what is wrong. */
  rules: z.unknown().optional(),
});

export type ParsedPiiSettings = { ok: true; settings: PiiSettings } | { ok: false; error: string };

/** A choice sent by the settings page. A switch that says what the template says is dropped. */
export function parsePiiSettings(raw: unknown): ParsedPiiSettings {
  const parsed = schema.safeParse(raw);
  if (!parsed.success) return { ok: false, error: "The PII Redaction settings are invalid." };
  const { enabled, preset, overrides, maskStyle } = parsed.data;
  const unknown = Object.keys(overrides).find((type) => !isPiiType(type));
  if (unknown !== undefined) return { ok: false, error: `"${unknown}" is not a PII type.` };
  const rules = checkCustomRules(parsed.data.rules ?? []);
  if (!rules.ok) return { ok: false, error: rules.error };
  return {
    ok: true,
    settings: {
      enabled,
      preset,
      overrides: overridesFor(preset, selectedTypes({ preset, overrides })),
      maskStyle,
      rules: rules.rules,
    },
  };
}

/** A stored row, read without trust: a value that is no longer valid reads as the default. */
export function settingsOfRow(row: {
  enabled: boolean;
  preset: string;
  overrides: unknown;
  maskStyle: string;
  customRules?: unknown;
}): PiiSettings {
  const preset = DEFAULT_PII_SETTINGS.preset;
  const overrides: PiiOverrides = {};
  if (row.overrides && typeof row.overrides === "object" && !Array.isArray(row.overrides)) {
    for (const [type, on] of Object.entries(row.overrides)) {
      if (isPiiType(type) && typeof on === "boolean") overrides[type] = on;
    }
  }
  return {
    enabled: row.enabled,
    preset,
    overrides: overridesFor(preset, selectedTypes({ preset, overrides })),
    maskStyle: (OFFERED_MASK_STYLES as readonly string[]).includes(row.maskStyle)
      ? (row.maskStyle as MaskStyle)
      : DEFAULT_PII_SETTINGS.maskStyle,
    rules: readCustomRules(row.customRules),
  };
}
