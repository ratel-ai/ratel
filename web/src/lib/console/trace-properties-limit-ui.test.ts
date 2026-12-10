import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement } from "react";
import { TracePropertiesLimit } from "@/components/console/settings/TracePropertiesLimit";
import type { IndexAllowance } from "@/lib/ingest/properties/limit";
import { render, visibleText } from "@/lib/views/tasks/test-support";

const limitOf = (allowance: IndexAllowance) =>
  render(createElement(TracePropertiesLimit, { allowance }));

test("below the limit: how many are used, and no notice", () => {
  const text = visibleText(limitOf({ used: 12, limit: 20, notice: null }));
  assert.match(text, /12 of 20 indexed/);
  assert.doesNotMatch(text, /You cannot index/);
});

test("at the limit: the notice and its action, before a try", () => {
  const html = limitOf({
    used: 20,
    limit: 20,
    notice: { message: "The limit is 20.", action: { label: "Ask for more", href: "/ask" } },
  });
  assert.match(visibleText(html), /20 of 20 indexed[\s\S]*The limit is 20\./);
  assert.match(html, /href="\/ask"[^>]*>Ask for more</);
});

test("with a limit of 0 or no limit: the count alone", () => {
  const notice = { message: "It is turned off.", action: null };
  const off = visibleText(limitOf({ used: 0, limit: 0, notice }));
  assert.match(off, /0 indexed[\s\S]*It is turned off\./);
  assert.doesNotMatch(off, /\d of \d/);
  assert.match(
    visibleText(limitOf({ used: 3, limit: Number.POSITIVE_INFINITY, notice: null })),
    /3 indexed/,
  );
});
