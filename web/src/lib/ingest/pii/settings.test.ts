import assert from "node:assert/strict";
import { test } from "node:test";
import {
  DEFAULT_PII_SETTINGS,
  type PiiSettings,
  parsePiiSettings,
  settingsOfRow,
} from "@/lib/ingest/pii/settings";

const CHOICE: PiiSettings = {
  enabled: true,
  preset: "default",
  overrides: { IP_ADDRESS: true, PHONE: false },
  maskStyle: "hashed",
};

test("a project with no row has redaction off, on the Default preset", () => {
  assert.deepEqual(DEFAULT_PII_SETTINGS, {
    enabled: false,
    preset: "default",
    overrides: {},
    maskStyle: "label",
  });
});

test("a valid choice is kept; a switch that says what the preset says is dropped", () => {
  assert.deepEqual(parsePiiSettings(CHOICE), { ok: true, settings: CHOICE });
  const same = parsePiiSettings({ ...CHOICE, overrides: { EMAIL: true, IP_ADDRESS: true } });
  assert.deepEqual(same, { ok: true, settings: { ...CHOICE, overrides: { IP_ADDRESS: true } } });
});

test("an unknown preset, style, type or field is refused, and so is a value that is no switch", () => {
  const refused: unknown[] = [
    null,
    "on",
    { ...CHOICE, preset: "paranoid" },
    { ...CHOICE, maskStyle: "blur" },
    { ...CHOICE, overrides: { NOT_A_TYPE: true } },
    { ...CHOICE, overrides: { EMAIL: "yes" } },
    { ...CHOICE, enabled: "true" },
    { ...CHOICE, salt: "mine" },
    { enabled: true },
  ];
  for (const raw of refused) {
    const result = parsePiiSettings(raw);
    assert.ok(!result.ok && result.error.length > 0, JSON.stringify(raw));
  }
  const unknown = parsePiiSettings({ ...CHOICE, overrides: { NOT_A_TYPE: true } });
  assert.ok(!unknown.ok && /NOT_A_TYPE/.test(unknown.error));
});

test("a stored row is read without trust: what is not valid falls back to the default", () => {
  assert.deepEqual(
    settingsOfRow({
      enabled: true,
      preset: "strict",
      overrides: { CITY: false },
      maskStyle: "partial",
    }),
    { enabled: true, preset: "strict", overrides: { CITY: false }, maskStyle: "partial" },
  );
  // A type that a later version removed, a style that it renamed: the row still reads.
  assert.deepEqual(
    settingsOfRow({
      enabled: true,
      preset: "x",
      overrides: { GONE: true, CITY: 1 },
      maskStyle: "y",
    }),
    { enabled: true, preset: "default", overrides: {}, maskStyle: "label" },
  );
  assert.deepEqual(
    settingsOfRow({ enabled: false, preset: "relaxed", overrides: null, maskStyle: "label" }),
    { enabled: false, preset: "relaxed", overrides: {}, maskStyle: "label" },
  );
});
