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

test("the stored preset's tab is open, its types are fixed, and the tabs come first", () => {
  const html = form();
  assert.match(html, /data-pii-tabs="default"/);
  assert.deepEqual(
    [...html.matchAll(/role="tab"[^>]*>([^<]+)</g)].map((match) => match[1]),
    ["Relaxed", "Default", "Strict", "Custom"],
  );
  const tab = slice(html, 'data-pii-tab="default"', "data-masked-text");
  assert.match(textOf(tab), /Relaxed, and who the person is\..*types\..*use Custom/);
  // Fixed: no box in a preset's tab can be switched.
  assert.equal(switchable(tab), 0);
  assert.match(slice(tab, 'data-pii-type="EMAIL"', "</div>"), /data-checked=""/);
  assert.ok(!/data-checked/.test(slice(tab, 'data-pii-type="IP_ADDRESS"', ">")));
  assert.ok(html.indexOf("data-pii-tabs") < html.indexOf("data-masked-text"));
});

test("a choice that differs from its preset opens on Custom, where each type can be switched", () => {
  const html = form({ overrides: { IP_ADDRESS: true } });
  assert.match(html, /data-pii-tabs="custom"/);
  const tab = slice(html, 'data-pii-tab="custom"', "data-masked-text");
  assert.match(textOf(tab), /Pick the types yourself/);
  assert.match(
    textOf(slice(tab, "data-start-from", "</div>")),
    /Start from.*Relaxed.*Default.*Strict/,
  );
  assert.match(slice(tab, 'data-pii-type="IP_ADDRESS"', ">"), /data-checked=""/);
  assert.equal(switchable(tab), tab.match(/role="checkbox"/g)?.length);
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

test("a member who is not an admin reads the choice and cannot change it", () => {
  const html = form({ enabled: true }, false);
  assert.ok(textOf(html).includes(PII_READ_ONLY));
  assert.ok(!/<button[^>]*type="submit"/.test(html));
  assert.match(form({ enabled: true }), /<button[^>]*type="submit"/);
});
