import assert from "node:assert/strict";
import { test } from "node:test";
import { PII_TYPE_IDS, PII_TYPES } from "@/lib/ingest/pii/catalogue";
import { selectedTypes } from "@/lib/ingest/pii/presets";
import { DEFAULT_PII_SETTINGS, type PiiSettings } from "@/lib/ingest/pii/settings";
import {
  PAGE_TABS,
  PREVIEW_SAMPLE,
  pageSettings,
  pageStateOf,
  presetChoice,
  previewOf,
  sameSettings,
  settingsOfPage,
  startFrom,
  typeGroups,
  withGroup,
  withPreset,
  withType,
} from "@/lib/ingest/pii/settings-view";

const settings: PiiSettings = { ...DEFAULT_PII_SETTINGS, enabled: true };

test("a type switched against its preset stays on that preset's tab, and a preset picked drops the switch", () => {
  assert.equal(presetChoice(settings), "strict");
  const noIp = withType(settings, "IP_ADDRESS", false);
  assert.deepEqual(noIp.overrides, { IP_ADDRESS: false });
  assert.equal(presetChoice(noIp), "strict");
  // Switched back: it is the preset again, and nothing is stored about it.
  assert.deepEqual(withType(noIp, "IP_ADDRESS", true).overrides, {});
  assert.deepEqual(withType(settings, "EMAIL", false).overrides, { EMAIL: false });
  assert.deepEqual(withPreset(noIp, "relaxed"), { ...settings, preset: "relaxed", overrides: {} });
  // Custom starts with no type, and "Start from" copies a preset's types into it.
  const custom = withPreset(settings, "custom");
  assert.equal(
    typeGroups(custom)
      .flatMap((group) => group.types)
      .filter((row) => row.checked).length,
    0,
  );
  assert.equal(presetChoice(custom), "custom");
  assert.deepEqual(
    selectedTypes(startFrom(custom, "relaxed")),
    selectedTypes(withPreset(settings, "relaxed")),
  );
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

test("every tab keeps its own types, and the open tab is what the page saves", () => {
  const stored = withType(settings, "IP_ADDRESS", false);
  const state = pageStateOf(stored);
  // A stored choice opens on the tab it was saved from, with its switches.
  assert.equal(state.tab, "strict");
  assert.deepEqual(settingsOfPage(state).overrides, { IP_ADDRESS: false });

  // The other tabs start as their preset: Relax full, Custom empty.
  assert.deepEqual(settingsOfPage({ ...state, tab: "relaxed" }), {
    ...settings,
    preset: "relaxed",
    overrides: {},
  });
  // A change on one tab stays on that tab while another is open.
  const edited: typeof state = {
    ...state,
    tab: "relaxed",
    selections: {
      ...state.selections,
      relaxed: withGroup(state.selections.relaxed, "contact", true),
      custom: withType(state.selections.custom, "EMAIL", true),
    },
  };
  assert.deepEqual(settingsOfPage(edited).overrides, { EMAIL: true, PHONE: true });
  assert.deepEqual(settingsOfPage(edited, "strict").overrides, { IP_ADDRESS: false });
  assert.deepEqual(settingsOfPage(edited, "custom").overrides, { EMAIL: true });

  const chosen = (tab: Parameters<typeof settingsOfPage>[1]) =>
    typeGroups(settingsOfPage(state, tab))
      .flatMap((group) => group.types)
      .filter((row) => row.checked).length;
  assert.equal(chosen("custom"), 0);
  assert.equal(chosen("strict"), PII_TYPE_IDS.length - 1);
  assert.ok(chosen("relaxed") > 0 && chosen("relaxed") < chosen("strict"));
  assert.deepEqual(
    PAGE_TABS.map((tab) => tab.label),
    ["Relax", "Strict", "Custom"],
  );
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
  assert.equal(
    typeGroups(withPreset(settings, "relaxed"))
      .flatMap((group) => group.types)
      .find((row) => row.id === "EMAIL")?.checked,
    false,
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
  for (const type of [
    "EMAIL",
    "PHONE",
    "PERSON_NAME",
    "ADDRESS",
    "POSTAL_CODE",
    "IP_ADDRESS",
    "CITY",
  ]) {
    assert.ok(types("strict").includes(type as never), type);
  }

  const preview = previewOf(PREVIEW_SAMPLE, settings);
  const masked = preview.parts.map((part) => part.text).join("");
  assert.match(masked, /My email is \[EMAIL\] and my phone is \[PHONE\]\./);
  assert.match(masked, /"first_name":"\[NAME\]"/);
  // A name in a sentence is not found by rules: the page says so, and the sample shows it.
  assert.match(masked, /^Hi, I am Ana Rios\./);
  assert.ok(preview.parts.some((part) => part.type === "EMAIL" && part.text === "[EMAIL]"));
});

test("a category switches all its types at once, and shows whether it is on in full or in part", () => {
  const relax = withPreset(settings, "relaxed");
  const chosen = (selection: PiiSettings) =>
    Object.fromEntries(typeGroups(selection).map((group) => [group.id, group.chosen]));
  assert.deepEqual(chosen(relax), {
    contact: "none",
    personal: "none",
    financial: "some",
    government: "all",
    secret: "all",
    network: "none",
    device: "none",
  });
  const withContact = withGroup(relax, "contact", true);
  assert.deepEqual(withContact.overrides, { EMAIL: true, PHONE: true });
  assert.equal(chosen(withContact).contact, "all");
  assert.deepEqual(withGroup(withContact, "contact", false).overrides, {});
  assert.deepEqual(
    withGroup(settings, "government", false).overrides,
    Object.fromEntries(
      typeGroups(settings)
        .find((group) => group.id === "government")
        ?.types.map((type) => [type.id, false]) ?? [],
    ),
  );
  for (const group of typeGroups(settings)) assert.ok(group.note.length > 0, group.id);
});
