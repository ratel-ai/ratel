import assert from "node:assert/strict";
import { test } from "node:test";
import { PII_TYPE_IDS } from "@/lib/ingest/pii/catalogue";
import { presetTypes, selectedTypes } from "@/lib/ingest/pii/presets";
import {
  DEFAULT_PII_SETTINGS,
  type PiiSettings,
  parsePiiSettings,
  settingsOfRow,
} from "@/lib/ingest/pii/settings";

const CHOICE: PiiSettings = {
  enabled: true,
  preset: "standard",
  overrides: { IP_ADDRESS: false, IBAN: false },
  maskStyle: "hashed",
  rules: [],
};

test("a project with no row has redaction off, on the template with every type", () => {
  assert.deepEqual(DEFAULT_PII_SETTINGS, {
    enabled: false,
    preset: "standard",
    overrides: {},
    maskStyle: "label",
    rules: [],
  });
  assert.equal(selectedTypes(DEFAULT_PII_SETTINGS).size, PII_TYPE_IDS.length);
});

test("a valid choice is kept; a switch that says what the template says is dropped", () => {
  assert.deepEqual(parsePiiSettings(CHOICE), { ok: true, settings: CHOICE });
  const same = parsePiiSettings({ ...CHOICE, overrides: { API_KEY: true, IBAN: false } });
  assert.deepEqual(same, { ok: true, settings: { ...CHOICE, overrides: { IBAN: false } } });
  // No preset sent: the template.
  const { preset: _preset, ...without } = CHOICE;
  assert.deepEqual(parsePiiSettings(without), { ok: true, settings: CHOICE });
});

test("an unknown preset, style, type or field is refused, and so is a value that is no switch", () => {
  const refused: unknown[] = [
    null,
    "on",
    { ...CHOICE, preset: "paranoid" },
    { ...CHOICE, preset: "relaxed" },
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
      preset: "standard",
      overrides: { CITY: false },
      maskStyle: "partial",
    }),
    {
      enabled: true,
      preset: "standard",
      overrides: { CITY: false },
      maskStyle: "partial",
      rules: [],
    },
  );
  // A type that a later version removed, a style that it renamed: the row still reads.
  assert.deepEqual(
    settingsOfRow({
      enabled: true,
      preset: "x",
      overrides: { GONE: true, CITY: 1 },
      maskStyle: "y",
    }),
    { enabled: true, preset: "standard", overrides: {}, maskStyle: "label", rules: [] },
  );
  // The project's own rules: a rule that no longer passes is dropped, the rest are kept.
  const rule = { kind: "terms", label: "PROJECT", values: ["Bluebird"] } as const;
  assert.deepEqual(
    settingsOfRow({
      enabled: true,
      preset: "standard",
      overrides: {},
      maskStyle: "label",
      customRules: [rule, { kind: "regex", label: "X", values: [".*"] }],
    }).rules,
    [rule],
  );
});

test("a row saved with a preset of an earlier draft reads as the template with the same types", () => {
  const relax = settingsOfRow({
    enabled: true,
    preset: "relaxed",
    overrides: { EMAIL: true },
    maskStyle: "label",
  });
  assert.equal(relax.preset, "standard");
  assert.deepEqual(
    [...selectedTypes(relax)].sort(),
    [...new Set([...presetTypes("relaxed"), "EMAIL"])].sort(),
  );
  const strict = settingsOfRow({
    enabled: true,
    preset: "strict",
    overrides: {},
    maskStyle: "label",
  });
  assert.deepEqual(strict.overrides, {});
  const custom = settingsOfRow({
    enabled: true,
    preset: "custom",
    overrides: { EMAIL: true },
    maskStyle: "label",
  });
  assert.deepEqual([...selectedTypes(custom)], ["EMAIL"]);
});

test("the project's own rules are checked with the choice, and say what is wrong", () => {
  const rules = [{ kind: "fields", label: "POLICY_NUMBER", values: [" policy_number ", ""] }];
  assert.deepEqual(parsePiiSettings({ ...CHOICE, rules }), {
    ok: true,
    settings: {
      ...CHOICE,
      rules: [{ kind: "fields", label: "POLICY_NUMBER", values: ["policy_number"] }],
    },
  });
  // No rules sent: none.
  const { rules: _none, ...without } = CHOICE;
  assert.deepEqual(parsePiiSettings(without), { ok: true, settings: CHOICE });
  const bad = parsePiiSettings({
    ...CHOICE,
    rules: [{ kind: "fields", label: "CUSTOM", values: ["x"] }],
  });
  assert.ok(!bad.ok && /reserved/.test(bad.error));
  // A built-in type's label is free: a project's keys can be masked as [API_KEY].
  const reused = parsePiiSettings({
    ...CHOICE,
    rules: [{ kind: "patterns", label: "API_KEY", values: ["rtl_[0-9]{12}"] }],
  });
  assert.ok(reused.ok);
});
