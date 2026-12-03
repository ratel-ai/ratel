import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { PiiRedactionForm } from "@/components/console/settings/PiiRedactionForm";
import { PII_GROUPS, PII_TYPE_IDS } from "@/lib/ingest/pii/catalogue";
import { DEFAULT_PII_SETTINGS, type PiiSettings } from "@/lib/ingest/pii/settings";
import {
  PII_FIELD_ONLY,
  PII_FREE_TEXT_NOTE,
  PII_NEW_DATA_NOTE,
  PII_NEW_DATA_TITLE,
  PII_PREVIEW_NOTE,
  PII_READ_ONLY,
  PII_SWITCH_LABEL,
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

/** The tags dropped, and the entities React writes read back. */
const textOf = (html: string) =>
  html
    .replace(/<[^>]+>/g, "")
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, "&")
    .replace(/&#x27;/g, "'");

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
  assert.match(PII_FREE_TEXT_NOTE, /not detected in free text yet/);
  assert.match(PII_PREVIEW_NOTE, /stays in your browser/);
});

test("every type is listed once under its group, with its example before and after", () => {
  const html = form();
  assert.deepEqual(
    [...html.matchAll(/data-pii-group="([^"]+)"/g)].map((match) => match[1]),
    PII_GROUPS.map((group) => group.id),
  );
  assert.deepEqual(
    [...html.matchAll(/data-pii-type="([^"]+)"/g)].map((match) => match[1]).sort(),
    [...PII_TYPE_IDS].sort(),
  );
  const email = textOf(slice(html, 'data-pii-type="EMAIL"', 'data-pii-type="PHONE"'));
  assert.match(email, /Email addresses.*ana\.rios@example\.com.*is stored as.*\[EMAIL\]/);
  // Names are found by field name only: the row says so.
  const name = slice(html, 'data-pii-type="PERSON_NAME"', 'data-pii-type="ADDRESS"');
  assert.ok(textOf(name).includes(PII_FIELD_ONLY));
  assert.ok(!email.includes(PII_FIELD_ONLY));
});

test("the top of the page says what each preset holds, and which one is chosen", () => {
  const html = form();
  const card = (preset: string) => slice(html, `data-preset="${preset}"`, "</label>");
  assert.match(
    textOf(card("relaxed")),
    /Card numbers.*National ID numbers of \d+ countries.*API keys/,
  );
  assert.match(textOf(card("default")), /Everything in Relaxed, and:.*Email addresses.*Names/);
  assert.match(
    textOf(card("strict")),
    /Everything in Default, and:.*IP addresses.*check digit alone/,
  );
  assert.match(card("default"), /checked=""/);
  assert.ok(!/checked=""/.test(card("strict")));
  // The presets come before the preview and the list.
  assert.ok(html.indexOf("data-presets") < html.indexOf("data-masked-text"));
});

test("values are masked as labels only: there is no style to choose, and no counts", () => {
  const html = form({ maskStyle: "hashed" });
  assert.ok(!/Mask style|Masked data|Hashed label|Partial/.test(textOf(html)));
  assert.ok(!html.includes("data-preview-counts"));
  assert.match(
    textOf(slice(html, 'data-pii-type="CREDIT_CARD"', 'data-pii-type="CARD_CVV"')),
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
  // Relaxed leaves who the person is, and masks payment data.
  assert.match(masked({ preset: "relaxed" }), /My email is ana\.rios@example\.com/);
  assert.match(masked({ preset: "relaxed" }), /refund the card \[CARD\]/);
  // One type switched off against the preset.
  assert.match(masked({ overrides: { EMAIL: false } }), /ana\.rios@example\.com.*\[PHONE\]/);
});

test("a preset with a type switched against it says so", () => {
  assert.ok(!textOf(form()).includes("With your changes"));
  const custom = form({ overrides: { IP_ADDRESS: true } });
  assert.match(textOf(slice(custom, 'data-preset="default"', "</label>")), /With your changes/);
});

test("a member who is not an admin reads the choice and cannot change it", () => {
  const html = form({ enabled: true }, false);
  assert.ok(textOf(html).includes(PII_READ_ONLY));
  assert.ok(!/<button[^>]*type="submit"/.test(html));
  assert.match(form({ enabled: true }), /<button[^>]*type="submit"/);
});
