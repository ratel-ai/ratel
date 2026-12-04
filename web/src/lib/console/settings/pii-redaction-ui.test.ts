import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { CategoryTypes, PiiRedactionForm } from "@/components/console/settings/PiiRedactionForm";
import { PII_GROUPS, PII_TYPE_IDS } from "@/lib/ingest/pii/catalogue";
import { DEFAULT_PII_SETTINGS, type PiiSettings } from "@/lib/ingest/pii/settings";
import {
  PII_FIELD_AND_INTRO,
  PII_FIELD_ONLY,
  PII_FREE_TEXT_NOTE,
  PII_NEW_DATA_NOTE,
  PII_NEW_DATA_TITLE,
  PII_PREVIEW_NOTE,
  PII_READ_ONLY,
  PII_SWITCH_LABEL,
  RULES_EMPTY,
  RULES_INTRO,
  RULES_TITLE,
  typeGroups,
} from "@/lib/ingest/pii/settings-view";

function form(settings: Partial<PiiSettings> = {}, canChange = true): string {
  return renderToStaticMarkup(
    createElement(PiiRedactionForm, {
      projectId: "p1",
      initial: { ...DEFAULT_PII_SETTINGS, ...settings },
      canChange,
    }),
  );
}

/** The info dialog's body for one category of a choice. */
function categoryTypes(group: string, settings: Partial<PiiSettings> = {}, switchable = false) {
  const found = typeGroups({ ...DEFAULT_PII_SETTINGS, ...settings }).find(
    (row) => row.id === group,
  );
  assert.ok(found, group);
  return renderToStaticMarkup(
    createElement(CategoryTypes, { group: found, switchable, onSwitch: () => {} }),
  );
}

/** The tags dropped, and the entities React writes read back. */
const textOf = (html: string) =>
  html
    .replace(/<[^>]+>/g, "")
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, "&")
    .replace(/&#x27;/g, "'");

/** The boxes in some markup that the reader can switch. */
const switchable = (html: string) =>
  [...html.matchAll(/<span[^>]*role="checkbox"[^>]*>/g)].filter(
    (match) => !match[0].includes('data-disabled=""'),
  ).length;

const slice = (html: string, marker: string, end: string) => {
  const from = html.indexOf(marker);
  assert.ok(from >= 0, `${marker} is on the page`);
  return html.slice(from, html.indexOf(end, from));
};

test("the page says what redaction covers, and the two limits to know before relying on it", () => {
  const text = textOf(form());
  for (const copy of [
    PII_SWITCH_LABEL,
    PII_NEW_DATA_TITLE,
    PII_NEW_DATA_NOTE,
    PII_FREE_TEXT_NOTE,
    PII_PREVIEW_NOTE,
  ]) {
    assert.ok(text.includes(copy), copy);
  }
  assert.equal(PII_SWITCH_LABEL, "Redact personal data before it is stored");
  assert.match(PII_FREE_TEXT_NOTE, /"my name is".*not detected yet/);
  assert.match(PII_PREVIEW_NOTE, /stays in your browser/);
});

test("each category is one row with one box and an info button, and no type is listed", () => {
  const html = form();
  assert.deepEqual(
    [...html.matchAll(/data-pii-group="([^"]+)"/g)].map((match) => match[1]),
    PII_GROUPS.map((group) => group.id),
  );
  assert.ok(!html.includes("data-pii-type="));
  for (const group of PII_GROUPS) {
    const row =
      html.split('data-pii-group="').find((part) => part.startsWith(`${group.id}"`)) ?? "";
    assert.equal(row.match(/role="checkbox"/g)?.length, 1, group.id);
    assert.ok(row.includes(`aria-label="What ${group.label} covers"`), group.id);
  }
  const government = textOf(slice(html, 'data-pii-group="government"', 'data-pii-group="secret"'));
  assert.match(government, /Government IDs.*24 countries.*28 of 28 types/);
});

test("the info dialog lists a category's types, each with its example before and after", () => {
  const contact = categoryTypes("contact");
  assert.deepEqual(
    [...contact.matchAll(/data-pii-type="([^"]+)"/g)].map((match) => match[1]),
    ["EMAIL", "PHONE"],
  );
  const email = textOf(slice(contact, 'data-pii-type="EMAIL"', 'data-pii-type="PHONE"'));
  assert.match(email, /Email addresses.*ana\.rios@example\.com.*is stored as.*\[EMAIL\]/);
  assert.ok(!email.includes(PII_FIELD_ONLY));
  // Names are found by field name only: the row says so.
  const personal = textOf(categoryTypes("personal"));
  assert.ok(personal.includes(PII_FIELD_ONLY) && personal.includes(PII_FIELD_AND_INTRO));
  // Every type is in one category's dialog.
  const all = PII_GROUPS.flatMap((group) =>
    [...categoryTypes(group.id).matchAll(/data-pii-type="([^"]+)"/g)].map((match) => match[1]),
  );
  assert.deepEqual(all.sort(), [...PII_TYPE_IDS].sort());
  // Fixed in a preset's tab; switchable in Custom.
  assert.equal(switchable(categoryTypes("government")), 0);
  assert.equal(switchable(categoryTypes("government", {}, true)), 28);
  const relax = categoryTypes("contact", { preset: "relaxed" });
  assert.ok(!/data-checked/.test(slice(relax, 'data-pii-type="EMAIL"', ">")));
});

test("the stored choice's tab is open, the tabs come first, and every tab can be switched", () => {
  const html = form();
  assert.match(html, /data-pii-tabs="strict"/);
  assert.deepEqual(
    [...html.matchAll(/role="tab"[^>]*>([^<]+)</g)].map((match) => match[1]),
    ["Relax", "Strict", "Custom"],
  );
  const tab = slice(html, 'data-pii-tab="strict"', "data-masked-text");
  assert.match(
    textOf(tab),
    /Everything Ratel can find: Relax, and who the person is.*types chosen/,
  );
  assert.equal(switchable(tab), PII_GROUPS.length);
  assert.deepEqual(
    [...tab.matchAll(/data-chosen="([^"]+)"/g)].map((match) => match[1]),
    PII_GROUPS.map(() => "all"),
  );
  // Nothing changed yet: no reset, and "Start from" is Custom's alone.
  assert.ok(!tab.includes("data-reset") && !tab.includes("data-start-from"));
  // Relax holds part of a category: its box shows it.
  const relax = form({ preset: "relaxed" });
  assert.match(relax, /data-pii-group="financial" data-chosen="some"/);
  assert.match(relax, /data-pii-group="contact" data-chosen="none"/);
  assert.ok(html.indexOf("data-pii-tabs") < html.indexOf("data-masked-text"));
});

test("a preset with switches opens on its own tab with a reset; Custom starts empty", () => {
  const html = form({ overrides: { IP_ADDRESS: false } });
  assert.match(html, /data-pii-tabs="strict"/);
  const tab = slice(html, 'data-pii-tab="strict"', "data-masked-text");
  assert.match(tab, /data-pii-group="network" data-chosen="some"/);
  assert.match(textOf(slice(tab, "data-reset", "</div>")), /Reset to Strict/);

  const custom = form({ preset: "custom", overrides: { EMAIL: true } });
  assert.match(custom, /data-pii-tabs="custom"/);
  const own = slice(custom, 'data-pii-tab="custom"', "data-masked-text");
  assert.match(textOf(own), /Nothing is chosen to start with/);
  assert.match(textOf(slice(own, "data-start-from", "</div>")), /Start from.*Relax.*Strict/);
  assert.match(own, /data-pii-group="contact" data-chosen="some"/);
  assert.match(own, /data-pii-group="secret" data-chosen="none"/);
});

test("values are masked as labels only: there is no style to choose, and no counts", () => {
  const html = form({ maskStyle: "hashed" });
  assert.ok(!/Mask style|Masked data|Hashed label|Partial/.test(textOf(html)));
  assert.ok(!html.includes("data-preview-counts"));
  const financial = categoryTypes("financial", { maskStyle: "hashed" });
  assert.match(
    textOf(slice(financial, 'data-pii-type="CREDIT_CARD"', 'data-pii-type="CARD_CVV"')),
    /is stored as \[CARD\]/,
  );
  assert.match(
    slice(html, "data-masked-text", "</pre>"),
    /<mark title="Email addresses"[^>]*>\[EMAIL\]<\/mark>/,
  );
});

test("the preview follows the preset and the single types", () => {
  const masked = (settings: Partial<PiiSettings>) =>
    textOf(slice(form(settings), "data-masked-text", "</pre>"));
  assert.match(masked({}), /My email is \[EMAIL\] and my phone is \[PHONE\]\./);
  // Relax leaves who the person is, and masks payment data.
  assert.match(masked({ preset: "relaxed" }), /My email is ana\.rios@example\.com/);
  assert.match(masked({ preset: "relaxed" }), /refund the card \[CARD\]/);
  // One type switched off against the preset.
  assert.match(masked({ overrides: { EMAIL: false } }), /ana\.rios@example\.com.*\[PHONE\]/);
});

test("a member who is not an admin reads the choice and cannot change it", () => {
  const html = form({ enabled: true }, false);
  assert.ok(textOf(html).includes(PII_READ_ONLY));
  assert.ok(!/<button[^>]*type="submit"/.test(html));
  assert.match(form({ enabled: true }), /<button[^>]*type="submit"/);
});

test("your rules: a row each, with Edit and Remove for an admin only, and JSON for everyone", () => {
  const empty = textOf(form());
  for (const copy of [RULES_TITLE, RULES_INTRO, RULES_EMPTY, "Add rule", "Edit as JSON"]) {
    assert.ok(empty.includes(copy), copy);
  }
  const rules: PiiSettings["rules"] = [
    { kind: "fields", label: "POLICY_NUMBER", values: ["policy_number", "*_policy_id"] },
    { kind: "allow", values: ["support@acme.example"] },
  ];
  const html = form({ rules });
  assert.deepEqual(
    [...html.matchAll(/data-pii-rule="([^"]+)"/g)].map((match) => match[1]),
    ["fields", "allow"],
  );
  const text = textOf(html);
  assert.ok(text.includes("[POLICY_NUMBER]Field names: policy_number, *_policy_id"));
  assert.ok(text.includes("Never masksupport@acme.example"));
  assert.ok(!text.includes(RULES_EMPTY));
  assert.equal(text.match(/Edit(?! as)/g)?.length, 2);
  assert.equal(text.match(/Remove/g)?.length, 2);

  const member = textOf(form({ rules }, false));
  assert.ok(member.includes("[POLICY_NUMBER]"));
  assert.ok(member.includes("View as JSON"));
  for (const action of ["Add rule", "Edit as JSON", "Remove"])
    assert.ok(!member.includes(action), action);
});

test("the preview marks what your rules mask, with the rule's label as its title", () => {
  const html = form({
    rules: [{ kind: "terms", label: "GREETING", values: ["Hi"] }],
  });
  assert.match(html, /<mark title="Your rule \[GREETING\]"[^>]*>\[GREETING\]<\/mark>/);
});
