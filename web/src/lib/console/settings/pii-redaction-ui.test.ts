import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import {
  CategoryTypes,
  PiiRedactionForm,
  RuleGuide,
  RuleLines,
  RulesReadout,
  RuleTester,
  syncPreviewAnimations,
} from "@/components/console/settings/PiiRedactionForm";
import { PII_GROUPS, PII_TYPE_IDS } from "@/lib/ingest/pii/catalogue";
import { DEFAULT_PII_SETTINGS, type PiiSettings } from "@/lib/ingest/pii/settings";
import {
  draftLines,
  NEW_RULE,
  PII_FIELD_AND_INTRO,
  PII_FIELD_ONLY,
  PII_READ_ONLY,
  PII_SWITCH_LABEL,
  RULES_EMPTY,
  RULES_PLAIN,
  RULES_TITLE,
  type RuleDraft,
  savedLines,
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

test("the page has no notice box, and no title has a subtext", () => {
  const html = form();
  const text = textOf(html);
  assert.ok(text.includes(PII_SWITCH_LABEL));
  assert.equal(PII_SWITCH_LABEL, "Redact personal data before it is stored");
  for (const gone of ["Applies to data received", "already stored stays", "not detected yet"]) {
    assert.ok(!text.includes(gone), gone);
  }
  // A Section's description is the line under its title.
  assert.ok(!html.includes('class="mt-0.5 text-ui text-fg-muted"'));
});

test("with redaction off, the page shows the switch and nothing else", () => {
  const html = form({ enabled: false });
  assert.ok(textOf(html).includes(PII_SWITCH_LABEL));
  for (const part of ["data-pii-on", "data-pii-group", "data-pii-rules", "data-preview-text"]) {
    assert.ok(!html.includes(part), part);
  }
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
  // Each row's types are there, closed: no height, hidden from the reader and from the keyboard,
  // so the row can grow open with a transition.
  const panels = [...html.matchAll(/<div[^>]*data-pii-panel="([^"]+)"[^>]*>/g)];
  assert.equal(panels.length, PII_GROUPS.length);
  for (const [tag, state] of panels) {
    assert.equal(state, "closed");
    assert.match(tag, /aria-hidden="true"/);
    assert.match(tag, /inert=""/);
    assert.match(tag, /grid-rows-\[0fr\]/);
    assert.match(tag, /transition-\[grid-template-rows,opacity\]/);
    assert.match(tag, /motion-reduce:transition-none/);
  }
  for (const group of PII_GROUPS) {
    const row = (
      html.split('data-pii-group="').find((part) => part.startsWith(`${group.id}"`)) ?? ""
    ).split("data-pii-panel")[0];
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

test("every fade and haze of the preview runs on one beat, so a mark added later flashes with the others", () => {
  const fade = { animationName: "pii-fade-in", startTime: 11890 as number | null };
  const haze = { animationName: "pii-haze", startTime: null as number | null };
  const synced = { animationName: "pii-fade-out", startTime: 0 as number | null };
  const other = { animationName: "spin", startTime: 500 as number | null };
  const root = { getAnimations: () => [fade, haze, synced, other] } as unknown as Element;
  syncPreviewAnimations(root);
  assert.deepEqual(
    [fade.startTime, haze.startTime, synced.startTime, other.startTime],
    [0, 0, 0, 500],
  );
  syncPreviewAnimations({} as Element);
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
  for (const copy of [RULES_TITLE, RULES_EMPTY, "Add rule", "Edit as JSON", "How does it work?"]) {
    assert.ok(empty.includes(copy), copy);
  }
  const rules: PiiSettings["rules"] = [
    { kind: "fields", label: "POLICY_NUMBER", values: ["policy_number", "*_policy_id"] },
    { kind: "allow", values: ["support@acme.example"] },
  ];
  const html = form({ rules });
  assert.deepEqual(
    [...html.matchAll(/data-pii-rule="([^"]+)"/g)].map((match) => match[1]),
    ["mask", "allow"],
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

test("How does it work? shows what a line can be, how Ratel tells it, and an example of each", () => {
  // The guide is in a dialog behind the button, not on the page.
  assert.ok(!form().includes("data-pii-rule-guide"));
  assert.ok(!textOf(form()).includes(RULES_PLAIN));
  const html = renderToStaticMarkup(createElement(RuleGuide));
  assert.ok(textOf(html).includes(RULES_PLAIN));
  assert.match(textOf(html), /Up to 50 rules/);
  assert.deepEqual(
    [...html.matchAll(/data-pii-rule-kind="([^"]+)"/g)].map((match) => match[1]),
    ["terms", "fields", "patterns", "allow"],
  );
  const guide = textOf(slice(html, "data-pii-rule-guide", "</table>"));
  assert.match(guide, /a word or phrase, a field name, or a pattern \(regex\)\. Ratel tells which/);
  assert.match(guide, /A line with regex signs/);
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
function tester(draft: Partial<RuleDraft>, text: string, placeholder = "") {
  return renderToStaticMarkup(
    createElement(RuleTester, {
      draft: { ...NEW_RULE, ...draft },
      selection: { preset: "standard", overrides: {} },
      text,
      onText: () => {},
      placeholder,
    }),
  );
}

test("the rule editor tests one rule of words, field names and patterns on pasted text", () => {
  const empty = tester({ label: "PROJECT", values: "Project Falcon" }, "");
  assert.ok(!empty.includes("data-pii-rule-result"));
  const words = tester({ label: "PROJECT", values: "Project Falcon" }, "Ship project-falcon today");
  assert.match(textOf(words), /Masks 1 value\.Ship \[PROJECT\] today/);
  const field = tester(
    { label: "POLICY", values: "policy_number" },
    '{"policyNumber": "PN-1", "status": "open"}',
  );
  assert.match(textOf(field), /Masks 1 value\.\{"policyNumber": "\[POLICY\]", "status": "open"\}/);
  const mixed = tester(
    { label: "ACCOUNT_ID", values: "rtl_[0-9]{12}\nProject Falcon" },
    "Account rtl_204816390527 of Project Falcon, rtl_2048 is not one",
  );
  assert.match(
    textOf(mixed),
    /Masks 2 values\.Account \[ACCOUNT_ID\] of \[ACCOUNT_ID\], rtl_2048 is not one/,
  );
  const broken = tester({ label: "X_ID", values: "rtl_[0-9" }, "rtl_1");
  assert.match(textOf(broken), /not a pattern Ratel can run/);
});

test("the test box says so when the text pasted is the rule itself", () => {
  const html = tester(
    { label: "API_KEY", values: "rtl_[0-9]{12}" },
    "rtl_[0-9]{12}",
    "Account rtl_204816390527 is late",
  );
  assert.match(
    textOf(html),
    /This is the rule itself\. Paste a text the rule should mask, like: Account rtl_204816390527 is late/,
  );
});

test("the editor lists how it reads each line, with a picker to change it", () => {
  const lines = draftLines({
    ...NEW_RULE,
    values: "Project Falcon\npolicy_number\nrtl_[0-9]{12}\n[A-Z]{3}-[0-9]{4}\nrtl_[0-9",
  });
  const html = renderToStaticMarkup(
    createElement(RuleLines, { lines, pending: false, onSave: () => {}, onKind: () => {} }),
  );
  assert.doesNotMatch(html, /data-pending/);
  assert.deepEqual(
    [...html.matchAll(/data-pii-line="([^"]+)"/g)].map((match) => match[1]),
    ["terms", "fields", "patterns", "patterns", "patterns"],
  );
  assert.match(html, /aria-label="What policy_number is"/);
  const text = textOf(html);
  assert.match(text, /does not start with fixed text/);
  assert.match(text, /not a pattern Ratel can run/);
});

test("the editor reads the lines when the values are saved, not on every key", () => {
  const draft = { ...NEW_RULE, label: "X_ID", values: "Project Falcon" };
  const typed = savedLines(draft, "");
  assert.equal(typed.pending, true);
  assert.deepEqual(typed.lines, []);
  const html = renderToStaticMarkup(
    createElement(RuleLines, { ...typed, onSave: () => {}, onKind: () => {} }),
  );
  assert.match(html, /data-pending="true"/);
  assert.match(textOf(html), /Save values.*Save the values to see how Ratel reads each line\./);
  assert.doesNotMatch(html, /data-pii-line=/);

  const saved = savedLines(draft, draft.values);
  assert.equal(saved.pending, false);
  assert.deepEqual(
    saved.lines.map((line) => line.kind),
    ["terms"],
  );
  const still = savedLines({ ...draft, values: "Project Falcon\nrtl_[0-9" }, draft.values);
  assert.equal(still.pending, true);
  assert.deepEqual(
    still.lines.map((line) => line.value),
    ["Project Falcon"],
  );
  assert.equal(
    savedLines({ ...draft, values: " Project Falcon \n\n" }, draft.values).pending,
    false,
  );
});

test("the JSON read-out lists each value as Ratel reads it, once the rules are checked", () => {
  const json = JSON.stringify({
    rules: [
      { label: "API_KEY", values: ["rtl_[0-9]{12}", "Project Falcon", "api_key"] },
      { never_mask: ["support@acme.example"] },
    ],
  });
  const read = renderToStaticMarkup(
    createElement(RulesReadout, { text: json, pending: false, onCheck: () => {} }),
  );
  assert.deepEqual(
    [...read.matchAll(/data-pii-read="([^"]+)"/g)].map((match) => match[1]),
    ["Word or phrase", "Field name", "Pattern (regex)", "Never mask"],
  );
  assert.match(textOf(read), /\[API_KEY\]/);
  const waiting = renderToStaticMarkup(
    createElement(RulesReadout, { text: json, pending: true, onCheck: () => {} }),
  );
  assert.match(textOf(waiting), /Check the rules to see how Ratel reads each value\./);
  const broken = renderToStaticMarkup(
    createElement(RulesReadout, {
      text: '{"rules":[{"label":"X_ID","values":["rtl_[0-9"]}]}',
      pending: false,
      onCheck: () => {},
    }),
  );
  assert.match(textOf(broken), /Rule 1: "rtl_\[0-9" is not a pattern Ratel can run/);
});
