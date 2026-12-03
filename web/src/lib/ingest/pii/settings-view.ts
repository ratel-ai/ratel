import {
  PII_GROUPS,
  PII_TYPE_IDS,
  type PiiPreset,
  type PiiType,
  piiTypesOf,
} from "@/lib/ingest/pii/catalogue";
import { isCustom, overridesFor, policyOf, selectedTypes } from "@/lib/ingest/pii/presets";
import { previewRedaction, type RedactionPreview } from "@/lib/ingest/pii/redact";
import type { PiiSettings } from "@/lib/ingest/pii/settings";
import type { MaskStyle } from "@/lib/ingest/pii/types";

/**
 * What the Privacy tab of a project's Settings says and shows. Safe for the browser: the page
 * runs the rules of ingest on the text the reader types, and that text never leaves the page.
 *
 * The words are constants because they are a promise about customers' data: a test reads them.
 */

export const PII_SWITCH_LABEL = "Redact personal data before it is stored";

export const PII_INTRO =
  "Ratel finds personal data and credentials in the traces, logs and events this project sends, and masks them before anything is stored. The console and every data processor read the masked text only.";

/** The two limits a reader must know before they rely on it. */
export const PII_NEW_DATA_TITLE = "Applies to data received from now on";
export const PII_NEW_DATA_NOTE = "Data that is already stored stays as it is.";
export const PII_FREE_TEXT_NOTE =
  "Names, addresses and cities are found in structured fields only. They are not detected in free text yet.";

export const PII_PREVIEW_NOTE = "The text you type here stays in your browser. It is not sent.";
export const PII_FIELD_ONLY = "Structured fields only";
export const PII_READ_ONLY = "Only organization admins can change PII Redaction.";

export const PRESET_NOTES: Record<PiiPreset, string> = {
  relaxed: "Secrets, payment data and government IDs.",
  default: "Relaxed, and who the person is: emails, phones, names, addresses, birth dates.",
  strict:
    "Everything, IP addresses, coordinates and devices included. An ID number counts without a word that says what it is.",
};

export const MASK_STYLE_OPTIONS: readonly { value: MaskStyle; label: string; note: string }[] = [
  { value: "label", label: "Label", note: "The value becomes the name of its type." },
  { value: "partial", label: "Partial", note: "The last characters stay readable." },
  {
    value: "hashed",
    label: "Hashed label",
    note: "The same value gives the same token, so one person can be followed through a trace.",
  },
];

/**
 * The preview hashes with a fixed salt. A project's own salt stays on the server, so a token on
 * this page has the form of a stored token and not its characters.
 */
export const PREVIEW_SALT = "preview";

/** Made of parts, so that no scanner reads the sample as a leaked token. */
const SAMPLE_TOKEN = [
  "eyJhbGciOiJIUzI1NiJ9",
  "eyJzdWIiOiIxMjM0NTY3ODkwIn0",
  "dBjftJeZ4CVPmB92K27uhbUJU1p1r",
].join(".");

/** Made up: a user message, a tool result as JSON, and a header with a token. */
export const PREVIEW_SAMPLE = [
  "Hi, I am Ana Rios. I am writing about order 48213.",
  "My email is ana.rios@example.com and my phone is +34 612 345 678.",
  "Please refund the card 4111 1111 1111 1111, exp 08/27, CVV 123.",
  "",
  "Tool result (find_customer):",
  JSON.stringify({
    first_name: "Ana",
    last_name: "Rios",
    address: "Calle Mayor 12",
    city: "Madrid",
    postal_code: "28013",
    iban: "ES91 2100 0418 4502 0005 1332",
    last_ip: "203.0.113.42",
    orders: 3,
  }),
  "",
  `Authorization: Bearer ${SAMPLE_TOKEN}`,
].join("\n");

export type PresetChoice = PiiPreset | "custom";

/** What the preset control shows: the preset, or Custom when a type differs from it. */
export function presetChoice(settings: PiiSettings): PresetChoice {
  return isCustom(settings) ? "custom" : settings.preset;
}

/** A preset picked: the project's own switches are dropped. */
export function withPreset(settings: PiiSettings, preset: PiiPreset): PiiSettings {
  return { ...settings, preset, overrides: {} };
}

/** One type switched on or off, kept as a difference from the preset. */
export function withType(settings: PiiSettings, type: PiiType, on: boolean): PiiSettings {
  const types = selectedTypes(settings);
  if (on) types.add(type);
  else types.delete(type);
  return { ...settings, overrides: overridesFor(settings.preset, types) };
}

export function sameSettings(a: PiiSettings, b: PiiSettings): boolean {
  if (a.enabled !== b.enabled || a.preset !== b.preset || a.maskStyle !== b.maskStyle) return false;
  const [left, right] = [selectedTypes(a), selectedTypes(b)];
  return left.size === right.size && [...left].every((type) => right.has(type));
}

/** The masked text for the reader's own text, with the project's choice. */
export function previewOf(text: string, settings: PiiSettings): RedactionPreview {
  return previewRedaction(text, policyOf(settings, PREVIEW_SALT));
}

export interface TypeRow {
  id: PiiType;
  label: string;
  checked: boolean;
  /** Found only as the value of a named field in phase 1. */
  fieldOnly: boolean;
  original: string;
  masked: string;
}

export interface TypeGroup {
  id: string;
  label: string;
  types: TypeRow[];
}

const ONE_LINE = /\s*\n\s*/g;
const EXAMPLE_MAX = 44;

function oneLine(text: string): string {
  const flat = text.replace(ONE_LINE, " ");
  return flat.length > EXAMPLE_MAX ? `${flat.slice(0, EXAMPLE_MAX - 1)}…` : flat;
}

/**
 * The list of the page: every type under its group, with its own example before and after in
 * the chosen mask style. The example is masked whether the type is on or off: it shows what
 * switching it on does.
 */
export function typeGroups(settings: PiiSettings): TypeGroup[] {
  const chosen = selectedTypes(settings);
  const policy = {
    types: new Set(PII_TYPE_IDS),
    strict: false,
    style: settings.maskStyle,
    salt: PREVIEW_SALT,
  };
  return PII_GROUPS.map((group) => ({
    id: group.id,
    label: group.label,
    types: piiTypesOf(group.id).map((type) => ({
      id: type.id,
      label: type.label,
      checked: chosen.has(type.id),
      fieldOnly: type.found === "field",
      original: oneLine(type.example),
      masked: oneLine(
        previewRedaction(type.example, policy)
          .parts.map((part) => part.text)
          .join(""),
      ),
    })),
  }));
}
