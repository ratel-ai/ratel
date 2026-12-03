import { z } from "zod";
import { isPiiType, PII_PRESETS, type PiiPreset } from "@/lib/ingest/pii/catalogue";
import {
  isPiiPreset,
  overridesFor,
  type PiiOverrides,
  selectedTypes,
} from "@/lib/ingest/pii/presets";
import { MASK_STYLES, type MaskStyle } from "@/lib/ingest/pii/types";

/**
 * What a project chose for PII Redaction. Safe for the browser.
 *
 * `overrides` holds only the types the project switched against its preset, so a type that a
 * later version adds to a preset reaches the project without a migration.
 */
export interface PiiSettings {
  enabled: boolean;
  preset: PiiPreset;
  overrides: PiiOverrides;
  maskStyle: MaskStyle;
}

/** A project with no row: nothing is redacted. */
export const DEFAULT_PII_SETTINGS: PiiSettings = {
  enabled: false,
  preset: "default",
  overrides: {},
  maskStyle: "label",
};

const schema = z.strictObject({
  enabled: z.boolean(),
  preset: z.enum(PII_PRESETS),
  overrides: z.record(z.string(), z.boolean()),
  maskStyle: z.enum(MASK_STYLES),
});

export type ParsedPiiSettings = { ok: true; settings: PiiSettings } | { ok: false; error: string };

/** A choice sent by the settings page. A switch that says what the preset says is dropped. */
export function parsePiiSettings(raw: unknown): ParsedPiiSettings {
  const parsed = schema.safeParse(raw);
  if (!parsed.success) return { ok: false, error: "The PII Redaction settings are invalid." };
  const { enabled, preset, overrides, maskStyle } = parsed.data;
  const unknown = Object.keys(overrides).find((type) => !isPiiType(type));
  if (unknown !== undefined) return { ok: false, error: `"${unknown}" is not a PII type.` };
  return {
    ok: true,
    settings: {
      enabled,
      preset,
      overrides: overridesFor(preset, selectedTypes({ preset, overrides })),
      maskStyle,
    },
  };
}

/** A stored row, read without trust: a value that is no longer valid reads as the default. */
export function settingsOfRow(row: {
  enabled: boolean;
  preset: string;
  overrides: unknown;
  maskStyle: string;
}): PiiSettings {
  const preset = isPiiPreset(row.preset) ? row.preset : DEFAULT_PII_SETTINGS.preset;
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
    maskStyle: (MASK_STYLES as readonly string[]).includes(row.maskStyle)
      ? (row.maskStyle as MaskStyle)
      : DEFAULT_PII_SETTINGS.maskStyle,
  };
}
