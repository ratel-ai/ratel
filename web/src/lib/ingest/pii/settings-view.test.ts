import assert from "node:assert/strict";
import { test } from "node:test";
import { PII_TYPE_IDS, PII_TYPES } from "@/lib/ingest/pii/catalogue";
import { DEFAULT_PII_SETTINGS, type PiiSettings } from "@/lib/ingest/pii/settings";
import {
  PREVIEW_SAMPLE,
  pageSettings,
  presetChoice,
  presetSummaries,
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
  assert.ok(!sameSettings(settings, { ...settings, enabled: false }));
});

test("the page masks with labels only, whatever style a stored choice holds", () => {
  const stored: PiiSettings = { ...settings, maskStyle: "hashed" };
  assert.equal(pageSettings(stored).maskStyle, "label");
  // A stored style is not a change the reader has to save.
  assert.ok(sameSettings(stored, settings));
  for (const choice of [settings, stored, { ...settings, maskStyle: "partial" as const }]) {
    const masked = previewOf("mail ana.rios@example.com", choice).parts.map((part) => part.text);
    assert.deepEqual(masked, ["mail ", "[EMAIL]"]);
    const card = typeGroups(choice)
      .flatMap((group) => group.types)
      .find((row) => row.id === "CREDIT_CARD");
    assert.equal(card?.masked, "[CARD]");
  }
});

test("each preset says what it adds to the one before it", () => {
  const summaries = presetSummaries();
  assert.deepEqual(
    summaries.map((summary) => [summary.label, summary.adds]),
    [
      ["Relaxed", null],
      ["Default", "Relaxed"],
      ["Strict", "Default"],
    ],
  );
  const listed = (preset: string) =>
    summaries
      .find((summary) => summary.preset === preset)
      ?.groups.map((group) => `${group.label}: ${group.items.join(", ")}`);
  assert.deepEqual(listed("default"), [
    "Contact: Email addresses, Phone numbers",
    "Personal fields: Names, Street addresses, Postal codes, Dates of birth",
  ]);
  // National IDs are one line, with the number of countries.
  assert.ok(
    listed("relaxed")?.some((line) =>
      /^Government IDs: National ID numbers of \d+ countries, Passport numbers/.test(line),
    ),
  );
  assert.ok(listed("strict")?.some((line) => line.includes("IP addresses")));
  // Every type is in exactly one preset's list, so the three cards say everything.
  const items = summaries.flatMap((summary) => summary.groups.flatMap((group) => group.items));
  const national = PII_TYPES.filter((type) => /^[^:]+:/.test(type.label)).length;
  assert.equal(items.length, PII_TYPE_IDS.length - national + 1);
});

test("the list has every type once, each with an example that the rules mask", () => {
  const rows = typeGroups(settings).flatMap((group) => group.types);
  assert.deepEqual(rows.map((row) => row.id).sort(), [...PII_TYPE_IDS].sort());
  for (const row of rows) {
    assert.notEqual(row.masked, row.original, row.id);
    assert.ok(!row.original.includes("\n") && row.original.length <= 44, row.id);
  }
  assert.deepEqual(
    rows.filter((row) => row.fieldOnly).map((row) => row.id),
    PII_TYPES.filter((type) => type.found === "field").map((type) => type.id),
  );
  const email = rows.find((row) => row.id === "EMAIL");
  assert.deepEqual([email?.checked, email?.masked], [true, "[EMAIL]"]);
  assert.equal(rows.find((row) => row.id === "IP_ADDRESS")?.checked, false);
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
