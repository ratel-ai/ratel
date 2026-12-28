import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { CategoryTypes } from "@/components/console/settings/PiiCategories";
import { syncPreviewAnimations } from "@/components/console/settings/PiiPreview";
import { PiiRedactionForm } from "@/components/console/settings/PiiRedactionForm";
import {
  isLineEdit,
  RuleGuide,
  RuleLines,
  RulesReadout,
  RuleTester,
} from "@/components/console/settings/PiiRuleDialog";
import { PII_GROUPS, PII_TYPE_IDS } from "@/lib/ingest/pii/catalogue";
import { DEFAULT_PII_SETTINGS, type PiiSettings } from "@/lib/ingest/pii/settings";
import {
  draftLines,
  lineValueProblem,
  NEW_RULE,
  PII_FIELD_AND_INTRO,
  PII_FIELD_ONLY,
  PII_READ_ONLY,
  PII_SWITCH_LABEL,
  RULES_EMPTY,
  RULES_PLAIN,
  RULES_TITLE,
  type RuleDraft,
  typeGroups,
  withLineKind,
  withLines,
  withLineValue,
  withoutLine,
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
  // The row has the height of the button, so the button appearing does not move the table.
  for (const page of [html, switched])
    assert.match(page, /class="flex h-7 items-center gap-3" data-pii-count-row/);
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
  // The box that clips a closed row is the place of its screen-reader text too (`sr-only` is
  // absolute): without it, that text hangs below the page and the page scrolls past its end.
  assert.equal(
    html.match(/data-pii-panel="closed"[^>]*><div class="relative min-h-0 overflow-hidden">/g)
      ?.length,
    PII_GROUPS.length,
  );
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
  assert.match(email, /Email addresses.*ana\.rios@example\.com.*is stored as.*\[EMAIL_\w{6}\]/);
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

test("a value is masked with a code, a card with none: there is no style to choose, and no counts", () => {
  const html = form({ maskStyle: "label" });
  assert.ok(!/Mask style|Masked data|Hashed label|Partial/.test(textOf(html)));
  assert.ok(!html.includes("data-preview-counts"));
  const financial = categoryTypes("financial", { maskStyle: "label" });
  assert.match(
    textOf(slice(financial, 'data-pii-type="CREDIT_CARD"', 'data-pii-type="CARD_CVV"')),
    /is stored as \[CARD\]/,
  );
  const contact = categoryTypes("contact", { maskStyle: "label" });
  assert.match(textOf(contact), /is stored as \[EMAIL_\w{6}\]/);
});

test("the preview is one box: each masked value is marked with no emoji and fades to its original", () => {
  const html = form();
  assert.ok(!html.includes("Original text") && !html.includes("Masked text"));
  assert.match(html, /data-pii-preview="showing"/);
  assert.equal(html.match(/<textarea/g), null);
  assert.ok(textOf(html).includes("Edit text"));
  const email = slice(html, 'data-pii-mark="EMAIL"', "</mark>");
  assert.match(email, /class="pii-mark"/);
  assert.match(email, /title="Email addresses: stored as \[EMAIL_\w{6}\]"/);
  // Both sides sit in one place and fade into each other (pii-preview.css).
  assert.match(
    email,
    /class="pii-mark"><span aria-hidden="true" class="pii-flip"><span data-side="original">ana\.rios@example\.com<\/span><span data-side="masked">\[EMAIL_\w{6}\]<\/span><\/span>/,
  );
  // A screen reader reads the mask, not the fading text.
  assert.match(email, /<span class="sr-only">\[EMAIL_\w{6}\]<\/span>/);
  assert.match(previewText(html), /My email is \[EMAIL_\w{6}\] and my phone is \[PHONE_\w{6}\]\./);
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

test("the page says what stays readable, and that masking is permanent", () => {
  const text = textOf(form());
  assert.match(text, /Masking is permanent\. Ratel keeps no copy of the original/);
  assert.match(text, /Names in other sentences stay readable, like “Ana wants a refund”/);
  assert.ok(!textOf(form({ enabled: false })).includes("Masking is permanent"));
});

test("the preview follows the single types", () => {
  assert.match(previewText(form()), /refund the card \[CARD\]/);
  assert.match(
    previewText(form({ overrides: { EMAIL: false } })),
    /ana\.rios@example\.com.*\[PHONE_\w{6}\]/,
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
  assert.match(mark, /title="Your rule \[GREETING\]: stored as \[GREETING_\w{6}\]"/);
  assert.match(mark, /<span data-side="masked">\[GREETING_\w{6}\]<\/span>/);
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
    /rtl_\[0-9\]\{12\}.*Account rtl_204816390527 is late.*becomes.*Account \[ACCOUNT_ID_\w{6}\] is late/,
  );
  assert.match(
    guide,
    /\{"policy_number": "PN-88213"\}.*becomes.*\{"policy_number": "\[POLICY_NUMBER_\w{6}\]"\}/,
  );
  assert.match(guide, /Ship Project Falcon today.*becomes.*Ship \[PROJECT_\w{6}\] today/);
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
  assert.match(textOf(words), /Masks 1 value\.Ship \[PROJECT_\w{6}\] today/);
  const field = tester(
    { label: "POLICY", values: "policy_number" },
    '{"policyNumber": "PN-1", "status": "open"}',
  );
  assert.match(
    textOf(field),
    /Masks 1 value\.\{"policyNumber": "\[POLICY_\w{6}\]", "status": "open"\}/,
  );
  const mixed = tester(
    { label: "ACCOUNT_ID", values: "rtl_[0-9]{12}\nProject Falcon" },
    "Account rtl_204816390527 of Project Falcon, rtl_2048 is not one",
  );
  assert.match(
    textOf(mixed),
    /Masks 2 values\.Account \[ACCOUNT_ID_\w{6}\] of \[ACCOUNT_ID_\w{6}\], rtl_2048 is not one/,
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

/** The rule editor's line table for some lines. */
function lineTable(values: string, masks = true, adding = "") {
  return renderToStaticMarkup(
    createElement(RuleLines, {
      lines: draftLines({ ...NEW_RULE, action: masks ? "mask" : "allow", values }),
      masks,
      adding,
      onAdding: () => {},
      onAdd: () => {},
      onValue: () => true,
      onRemove: () => {},
      onKind: () => {},
    }),
  );
}

test("the line table is where values are written: each with its kind, a remove, and a row to add one", () => {
  const html = lineTable(
    "Project Falcon\npolicy_number\nrtl_[0-9]{12}\n[A-Z]{3}-[0-9]{4}\nrtl_[0-9",
  );
  assert.deepEqual(
    [...html.matchAll(/data-pii-line="([^"]+)"/g)].map((match) => match[1]),
    ["terms", "fields", "patterns", "patterns", "patterns"],
  );
  assert.match(html, /aria-label="What policy_number is"/);
  assert.match(html, /<input[^>]*aria-label="Value policy_number"[^>]*value="policy_number"/);
  assert.match(html, /aria-label="Remove policy_number"/);
  assert.match(html, /<input[^>]*aria-label="Add a value"/);
  const text = textOf(html);
  assert.match(text, /How Ratel reads each line/);
  assert.match(text, /does not start with fixed text/);
  assert.match(text, /not a pattern Ratel can run/);
  // There is no values box and no Save values button: the table is the editor.
  assert.ok(!html.includes("<textarea"));
  assert.ok(!text.includes("Save values"));

  const empty = lineTable("");
  assert.doesNotMatch(empty, /data-pii-line="/);
  assert.match(empty, /<button[^>]*disabled=""[^>]*>Add value<\/button>/);
  assert.doesNotMatch(
    lineTable("", true, "berca"),
    /<button[^>]*disabled=""[^>]*>Add value<\/button>/,
  );

  // A never-mask rule lists exact values: no kind to pick, and no pattern problem.
  const keep = lineTable("support@acme.example\nrtl_[0-9", false);
  assert.match(textOf(keep), /Values that stay readable/);
  assert.ok(!keep.includes("What support@acme.example is"));
  assert.ok(!textOf(keep).includes("not a pattern"));
  assert.deepEqual(
    [...keep.matchAll(/data-pii-line="([^"]+)"/g)].map((match) => match[1]),
    ["allow", "allow"],
  );
});

test("a line that could be a field name or a word asks which, and the table waits for the answer", () => {
  const html = lineTable("mobile\nProject Falcon");
  const row = slice(html, 'data-pii-line="ask"', 'data-pii-line="terms"');
  assert.match(textOf(row), /Is .mobile. a field name or a word\?/);
  assert.match(row, /<button[^>]*data-pii-answer="fields"/);
  assert.match(row, /<button[^>]*data-pii-answer="terms"/);
  // No picker with a guess in it.
  assert.ok(!row.includes("What mobile is"));
});

test("the line table adds, changes and removes values; a value is read once it is in the table", () => {
  let draft: RuleDraft = { ...NEW_RULE, label: "X_ID" };
  draft = withLines(draft, "Project Falcon");
  draft = withLines(draft, "api_key\n  rtl_[0-9]{12} \n\nProject Falcon");
  assert.deepEqual(
    draftLines(draft).map((line) => `${line.kind}:${line.value}`),
    ["terms:Project Falcon", "fields:api_key", "patterns:rtl_[0-9]{12}"],
  );
  draft = withLineKind(draft, "api_key", "terms");
  assert.deepEqual(draft.kinds, { api_key: "terms" });
  // A changed value keeps the kind the reader picked for it.
  draft = withLineValue(draft, "api_key", "policyNumber");
  assert.deepEqual(draft.kinds, { policyNumber: "terms" });
  assert.equal(draft.values, "Project Falcon\npolicyNumber\nrtl_[0-9]{12}");
  assert.equal(withLineValue(draft, "policyNumber", " ").values, "Project Falcon\nrtl_[0-9]{12}");
  // A value the rule already has changes nothing, and the table says why.
  assert.equal(withLineValue(draft, "policyNumber", "Project Falcon"), draft);
  assert.equal(
    lineValueProblem(draft, "policyNumber", " Project Falcon "),
    "Project Falcon is already a value of this rule.",
  );
  assert.equal(lineValueProblem(draft, "policyNumber", "policyNumber"), null);
  assert.equal(lineValueProblem(draft, "policyNumber", "claim_id"), null);
  assert.equal(withoutLine(draft, "Project Falcon").values, "policyNumber\nrtl_[0-9]{12}");
});

test("Escape in a value being changed puts it back and keeps the rule dialog open", () => {
  const inside = {
    closest: (selector: string) => (selector === "[data-pii-line-value]" ? {} : null),
  };
  const outside = { closest: () => null };
  assert.equal(isLineEdit(inside), true);
  assert.equal(isLineEdit(outside), false);
  assert.equal(isLineEdit(null), false);
  assert.equal(isLineEdit({}), false);
  // Each value of the table is marked, so the dialog can tell.
  const html = renderToStaticMarkup(
    createElement(RuleLines, {
      lines: [
        { value: "api_key", kind: "fields", told: "fields", ask: false, problem: null, hint: null },
      ],
      masks: true,
      adding: "",
      onAdding: () => {},
      onAdd: () => {},
      onValue: () => true,
      onRemove: () => {},
      onKind: () => {},
    }),
  );
  assert.match(html, /data-pii-line-value/);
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
