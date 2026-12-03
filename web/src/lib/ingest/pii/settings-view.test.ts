import assert from "node:assert/strict";
import { test } from "node:test";
import { PII_TYPE_IDS, PII_TYPES } from "@/lib/ingest/pii/catalogue";
import { DEFAULT_PII_SETTINGS, type PiiSettings } from "@/lib/ingest/pii/settings";
import {
  PREVIEW_SAMPLE,
  presetChoice,
  previewOf,
  sameSettings,
  typeGroups,
  withPreset,
  withType,
} from "@/lib/ingest/pii/settings-view";

const settings: PiiSettings = { ...DEFAULT_PII_SETTINGS, enabled: true };

test("a type switched against its preset shows as Custom, and a preset picked drops the switch", () => {
  assert.equal(presetChoice(settings), "default");
  const withIp = withType(settings, "IP_ADDRESS", true);
  assert.deepEqual(withIp.overrides, { IP_ADDRESS: true });
  assert.equal(presetChoice(withIp), "custom");
  // Switched back: it is the preset again, and nothing is stored about it.
  assert.deepEqual(withType(withIp, "IP_ADDRESS", false).overrides, {});
  assert.deepEqual(withType(settings, "EMAIL", false).overrides, { EMAIL: false });
  assert.deepEqual(withPreset(withIp, "strict"), { ...settings, preset: "strict", overrides: {} });
});

test("two choices are the same when they identify the same types the same way", () => {
  assert.ok(sameSettings(settings, withType(withType(settings, "EMAIL", false), "EMAIL", true)));
  assert.ok(!sameSettings(settings, withType(settings, "EMAIL", false)));
  assert.ok(!sameSettings(settings, { ...settings, maskStyle: "hashed" }));
  assert.ok(!sameSettings(settings, { ...settings, enabled: false }));
});

test("the list has every type once, each with an example that the rules mask", () => {
  for (const maskStyle of ["label", "partial", "hashed"] as const) {
    const rows = typeGroups({ ...settings, maskStyle }).flatMap((group) => group.types);
    assert.deepEqual(rows.map((row) => row.id).sort(), [...PII_TYPE_IDS].sort());
    for (const row of rows) {
      assert.notEqual(row.masked, row.original, `${row.id} in ${maskStyle}`);
      assert.ok(!row.original.includes("\n") && row.original.length <= 44, row.id);
    }
  }
  const rows = typeGroups(settings).flatMap((group) => group.types);
  assert.deepEqual(
    rows.filter((row) => row.fieldOnly).map((row) => row.id),
    PII_TYPES.filter((type) => type.found === "field").map((type) => type.id),
  );
  const email = rows.find((row) => row.id === "EMAIL");
  assert.deepEqual([email?.checked, email?.masked], [true, "[EMAIL]"]);
  assert.equal(rows.find((row) => row.id === "IP_ADDRESS")?.checked, false);
  assert.equal(
    typeGroups({ ...settings, maskStyle: "partial" })
      .flatMap((group) => group.types)
      .find((row) => row.id === "CREDIT_CARD")?.masked,
    "**** **** **** 1111",
  );
});

test("the sample text shows what each preset masks, and what the rules do not find", () => {
  const types = (preset: PiiSettings["preset"]) =>
    previewOf(PREVIEW_SAMPLE, withPreset(settings, preset)).counts.map((count) => count.type);
  assert.deepEqual(types("relaxed"), [
    "CREDIT_CARD",
    "CARD_CVV",
    "CARD_EXPIRY",
    "IBAN",
    "AUTH_TOKEN",
  ]);
  assert.deepEqual(types("default"), [
    "EMAIL",
    "PHONE",
    "PERSON_NAME",
    "ADDRESS",
    "POSTAL_CODE",
    "CREDIT_CARD",
    "CARD_CVV",
    "CARD_EXPIRY",
    "IBAN",
    "AUTH_TOKEN",
  ]);
  assert.ok(types("strict").includes("IP_ADDRESS") && types("strict").includes("CITY"));

  const preview = previewOf(PREVIEW_SAMPLE, settings);
  const masked = preview.parts.map((part) => part.text).join("");
  assert.match(masked, /My email is \[EMAIL\] and my phone is \[PHONE\]\./);
  assert.match(masked, /"first_name":"\[NAME\]"/);
  // A name in a sentence is not found by rules: the page says so, and the sample shows it.
  assert.match(masked, /^Hi, I am Ana Rios\./);
  assert.ok(preview.parts.some((part) => part.type === "EMAIL" && part.text === "[EMAIL]"));
});
