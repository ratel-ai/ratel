import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import {
  CategoryTypes,
  PiiRedactionForm,
  RuleTester,
} from "@/components/console/settings/PiiRedactionForm";
import { PII_GROUPS, PII_TYPE_IDS } from "@/lib/ingest/pii/catalogue";
import { DEFAULT_PII_SETTINGS, type PiiSettings } from "@/lib/ingest/pii/settings";
import {
  PII_FIELD_AND_INTRO,
  PII_FIELD_ONLY,
  PII_FREE_TEXT_NOTE,
  PII_NEW_DATA_NOTE,
  PII_NEW_DATA_TITLE,
  PII_READ_ONLY,
  PII_SWITCH_LABEL,
  RULES_EMPTY,
  RULES_PLAIN,
  RULES_TITLE,
  typeGroups,
} from "@/lib/ingest/pii/settings-view";

/** The page of a project that redacts, unless the settings say otherwise. */
function form(settings: Partial<PiiSettings> = {}, canChange = true): string {
  return renderToStaticMarkup(
    createElement(PiiRedactionForm, {
      projectId: "p1",
      initial: { ...DEFAULT_PII_SETTINGS, enabled: true, ...settings },
      canChange,
    }),
  );
}

/** The preview as the reader sees it at first: each mark as its mask. */
const previewText = (html: string) =>
  textOf(
    slice(html, "data-preview-text", "</pre>").replace(
      /<mark[^>]*>(?:(?!<\/mark>)[\s\S])*?<span class="sr-only">([^<]*)<\/span><\/mark>/g,
      "$1",
    ),
  );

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

test("the page says the two limits to know before relying on it, and no title has a subtext", () => {
  const html = form();
  const text = textOf(html);
  for (const copy of [
    PII_SWITCH_LABEL,
    PII_NEW_DATA_TITLE,
    PII_NEW_DATA_NOTE,
    PII_FREE_TEXT_NOTE,
  ]) {
    assert.ok(text.includes(copy), copy);
  }
  assert.equal(PII_SWITCH_LABEL, "Redact personal data before it is stored");
  assert.match(PII_FREE_TEXT_NOTE, /"my name is".*not detected yet/);
  // A Section's description is the line under its title.
  assert.ok(!html.includes('class="mt-0.5 text-ui text-fg-muted"'));
});

test("with redaction off, the page shows the switch and nothing else", () => {
  const html = form({ enabled: false });
  assert.ok(textOf(html).includes(PII_SWITCH_LABEL));
  for (const part of ["data-pii-on", "data-pii-group", "data-pii-rules", "data-preview-text"]) {
    assert.ok(!html.includes(part), part);
  }
  assert.ok(!textOf(html).includes(PII_NEW_DATA_TITLE));
  // The switch can still be saved.
  assert.match(html, /<button[^>]*type="submit"/);
  assert.match(form(), /data-pii-on/);
});

test("one template: no preset tabs, every category on, a reset once something is switched", () => {
  const html = form();
  assert.ok(!html.includes('role="tab"'));
  assert.ok(!/Relax|Strict|Custom/.test(textOf(html)));
  assert.match(
    textOf(html),
    new RegExp(`${PII_TYPE_IDS.length} of ${PII_TYPE_IDS.length} types on`),
  );
  assert.deepEqual(
    [...html.matchAll(/data-chosen="([^"]+)"/g)].map((match) => match[1]),
    PII_GROUPS.map(() => "all"),
  );
  assert.ok(!html.includes("data-reset"));
  const switched = form({ overrides: { IP_ADDRESS: false } });
  assert.match(switched, /data-pii-group="network" data-chosen="some"/);
  assert.match(textOf(slice(switched, "data-reset", "</div>")), /Reset to template/);
});

test("each category is one row with one box that opens in place, with no emoji, closed at first", () => {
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
    assert.match(
      row,
      new RegExp(`aria-expanded="false"[^>]*aria-label="Show the types of ${group.label}"`),
      group.id,
    );
    assert.equal(switchable(row), 1, group.id);
  }
  const government = textOf(slice(html, 'data-pii-group="government"', 'data-pii-group="secret"'));
  assert.match(government, /Government IDs.*28 of 28 types/);
  assert.ok(!html.includes("What Government IDs covers"), "no info button");
});

test("an open category lists its types, each with its example before and after", () => {
  const contact = categoryTypes("contact");
  assert.deepEqual(
    [...contact.matchAll(/data-pii-type="([^"]+)"/g)].map((match) => match[1]),
    ["EMAIL", "PHONE"],
  );
  const email = textOf(slice(contact, 'data-pii-type="EMAIL"', 'data-pii-type="PHONE"'));
  assert.match(email, /Email addresses.*ana\.rios@example\.com.*is stored as.*\[EMAIL\]/);
  assert.ok(!email.includes(PII_FIELD_ONLY));
  // Names are found by field name and after "my name is": the row says so.
  const personal = textOf(categoryTypes("personal"));
  assert.ok(personal.includes(PII_FIELD_ONLY) && personal.includes(PII_FIELD_AND_INTRO));
  // Every type is in one category's dialog.
  const all = PII_GROUPS.flatMap((group) =>
    [...categoryTypes(group.id).matchAll(/data-pii-type="([^"]+)"/g)].map((match) => match[1]),
  );
  assert.deepEqual(all.sort(), [...PII_TYPE_IDS].sort());
  assert.equal(switchable(categoryTypes("government")), 0);
  assert.equal(switchable(categoryTypes("government", {}, true)), 28);
  const off = categoryTypes("contact", { overrides: { EMAIL: false } });
  assert.ok(!/data-checked/.test(slice(off, 'data-pii-type="EMAIL"', ">")));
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
});

test("the preview is one box: each masked value is marked with no emoji and fades to its original", () => {
  const html = form();
  assert.ok(!html.includes("Original text") && !html.includes("Masked text"));
  assert.match(html, /data-pii-preview="showing"/);
  assert.equal(html.match(/<textarea/g), null);
  assert.ok(textOf(html).includes("Edit text"));
  const email = slice(html, 'data-pii-mark="EMAIL"', "</mark>");
  assert.match(email, /class="pii-mark"/);
  assert.match(email, /title="Email addresses: stored as \[EMAIL\]"/);
  // Both sides sit in one place and fade into each other (pii-preview.css).
  assert.match(
    email,
    /class="pii-mark"><span aria-hidden="true" class="pii-flip"><span data-side="original">ana\.rios@example\.com<\/span><span data-side="masked">\[EMAIL\]<\/span><\/span>/,
  );
  // A screen reader reads the mask, not the fading text.
  assert.match(email, /<span class="sr-only">\[EMAIL\]<\/span>/);
  assert.match(previewText(html), /My email is \[EMAIL\] and my phone is \[PHONE\]\./);
});

test("the preview follows the single types", () => {
  assert.match(previewText(form()), /refund the card \[CARD\]/);
  assert.match(
    previewText(form({ overrides: { EMAIL: false } })),
    /ana\.rios@example\.com.*\[PHONE\]/,
  );
});

test("a member who is not an admin reads the choice and cannot change it", () => {
  const html = form({}, false);
  assert.ok(textOf(html).includes(PII_READ_ONLY));
  assert.ok(!/<button[^>]*type="submit"/.test(html));
  assert.equal(switchable(html), 0);
  assert.match(form(), /<button[^>]*type="submit"/);
});

test("your rules: a row each, with Edit and Remove for an admin only, and JSON for everyone", () => {
  const empty = textOf(form());
  for (const copy of [RULES_TITLE, RULES_PLAIN, RULES_EMPTY, "Add rule", "Edit as JSON"]) {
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
  assert.equal(text.match(/Edit(?! as| text)/g)?.length, 2);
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
  const mark = slice(html, 'data-pii-mark="CUSTOM"', "</mark>");
  assert.match(mark, /title="Your rule \[GREETING\]: stored as \[GREETING\]"/);
  assert.match(mark, /<span data-side="masked">\[GREETING\]<\/span>/);
});

test("your rules say what to write: four kinds, each with an example, a regex under Patterns", () => {
  const html = form();
  assert.deepEqual(
    [...html.matchAll(/data-pii-rule-kind="([^"]+)"/g)].map((match) => match[1]),
    ["fields", "terms", "allow", "patterns"],
  );
  const guide = textOf(slice(html, "data-pii-rule-guide", "</table>"));
  assert.match(guide, /Write a regex under the kind Patterns/);
  assert.match(
    guide,
    /rtl_\[0-9\]\{12\}.*Account rtl_204816390527 is late.*becomes.*Account \[ACCOUNT_ID\] is late/,
  );
  assert.match(
    guide,
    /\{"policy_number": "PN-88213"\}.*becomes.*\{"policy_number": "\[POLICY_NUMBER\]"\}/,
  );
  assert.match(guide, /Ship Project Falcon today.*becomes.*Ship \[PROJECT\] today/);
});

/** The rule editor's test box, with some text in it. */
function tester(
  draft: { kind: "fields" | "terms" | "allow" | "patterns"; label: string; values: string },
  text: string,
) {
  return renderToStaticMarkup(
    createElement(RuleTester, {
      draft,
      selection: { preset: "standard", overrides: {} },
      text,
      onText: () => {},
      placeholder: "",
    }),
  );
}

test("the rule editor tests the rule on pasted text, and a regex outside Patterns is refused", () => {
  const empty = tester({ kind: "terms", label: "PROJECT", values: "Project Falcon" }, "");
  assert.ok(!empty.includes("data-pii-rule-result"));
  const words = tester(
    { kind: "terms", label: "PROJECT", values: "Project Falcon" },
    "Ship project-falcon today",
  );
  assert.match(textOf(words), /Masks 1 value\.Ship \[PROJECT\] today/);
  const field = tester(
    { kind: "fields", label: "POLICY", values: "policy_number" },
    '{"policyNumber": "PN-1", "status": "open"}',
  );
  assert.match(textOf(field), /Masks 1 value\.\{"policyNumber": "\[POLICY\]", "status": "open"\}/);
  const regex = tester({ kind: "terms", label: "ORDER", values: "^ORD-\\d{5}$" }, "ORD-12345");
  assert.match(regex, /data-pii-rule-result="error"/);
  // The values field says why; the test box says what to do.
  assert.match(textOf(regex), /Choose the kind Patterns above to test this regex/);
});

test("a pattern rule is tested with the engine ingest uses", () => {
  const account = tester(
    { kind: "patterns", label: "ACCOUNT_ID", values: "rtl_[0-9]{12}" },
    "Account rtl_204816390527 is late, rtl_2048 is not an account",
  );
  assert.match(textOf(account), /Masks 1 value\.Account \[ACCOUNT_ID\] is late, rtl_2048 is not/);
  const broken = tester({ kind: "patterns", label: "X_ID", values: "(a)\\1" }, "aa");
  assert.match(textOf(broken), /not a pattern Ratel can run/);
});

test("the test box says so when the text pasted is the rule itself", () => {
  const html = renderToStaticMarkup(
    createElement(RuleTester, {
      draft: { kind: "patterns", label: "API_KEY", values: "rtl_[0-9]{12}" },
      selection: { preset: "standard", overrides: {} },
      text: "rtl_[0-9]{12}",
      onText: () => {},
      placeholder: "Account rtl_204816390527 is late",
    }),
  );
  assert.match(
    textOf(html),
    /This is the rule itself\. Paste a text the rule should mask, like: Account rtl_204816390527 is late/,
  );
});
