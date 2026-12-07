import assert from "node:assert/strict";
import { test } from "node:test";
import { firstDataFrom, spansWithoutModelCalls } from "./first-data";

const none = { hasEvents: false, hasSpans: false };

test("nothing has arrived until an event, a span or an SDK event does", () => {
  assert.equal(
    firstDataFrom({ diagnostics: none, sdkLatestAt: null, hasModelCalls: false }).arrived,
    false,
  );
  assert.equal(
    firstDataFrom({
      diagnostics: { ...none, hasEvents: true },
      sdkLatestAt: null,
      hasModelCalls: false,
    }).arrived,
    true,
  );
  assert.equal(
    firstDataFrom({
      diagnostics: { ...none, hasSpans: true },
      sdkLatestAt: null,
      hasModelCalls: false,
    }).arrived,
    true,
  );
  assert.equal(
    firstDataFrom({ diagnostics: none, sdkLatestAt: new Date(), hasModelCalls: false }).arrived,
    true,
  );
});

test("the notice shows for spans with no model call, and only then", () => {
  const spans = { ...none, hasSpans: true };
  assert.equal(
    spansWithoutModelCalls(
      firstDataFrom({ diagnostics: spans, sdkLatestAt: null, hasModelCalls: false }),
    ),
    true,
  );
  assert.equal(
    spansWithoutModelCalls(
      firstDataFrom({ diagnostics: spans, sdkLatestAt: null, hasModelCalls: true }),
    ),
    false,
  );
  // SDK events alone are not spans: nothing to explain.
  assert.equal(
    spansWithoutModelCalls(
      firstDataFrom({ diagnostics: none, sdkLatestAt: new Date(), hasModelCalls: false }),
    ),
    false,
  );
});
