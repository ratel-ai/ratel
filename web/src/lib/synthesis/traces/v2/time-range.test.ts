import assert from "node:assert/strict";
import { test } from "node:test";
import { resolveTraceListView, resolveTraceRange } from "../view";
import {
  fromUtcInput,
  legacyWindowSearch,
  TRACE_QUICK_RANGES,
  toUtcInput,
  traceTimeWindow,
  traceTimeWindowLabel,
  withExactRange,
  withQuickRange,
} from "./time-range";

/** RTL-25: one time picker for every Traces tab, on one resolved interval. */

const NOW = new Date("2026-11-08T10:30:00.000Z");

test("the quick ranges keep the presets and add a rolling last 24 hours", () => {
  assert.deepEqual(
    TRACE_QUICK_RANGES.map((range) => range.id),
    ["24h", "7d", "14d", "30d", "3m", "12m"],
  );
});

test("Last 24 hours is a rolling window that ends now, not whole days", () => {
  const range = resolveTraceRange({ range: "24h" }, NOW);
  assert.equal(range.since.toISOString(), "2026-11-07T10:30:00.000Z");
  assert.equal(range.until.toISOString(), "2026-11-08T10:30:00.000Z");
  assert.deepEqual([range.from, range.to], ["2026-11-07", "2026-11-08"], "the days it touches");
  assert.deepEqual(range.days, ["2026-11-07", "2026-11-08"]);
});

test("an exact range keeps its instants: the start is in, the end is out", () => {
  const range = resolveTraceRange(
    { range: "exact", from: "2026-11-03T09:15:00.000Z", to: "2026-11-04T18:45:00.000Z" },
    NOW,
  );
  assert.equal(range.since.toISOString(), "2026-11-03T09:15:00.000Z");
  assert.equal(range.until.toISOString(), "2026-11-04T18:45:00.000Z");
  assert.deepEqual([range.from, range.to], ["2026-11-03", "2026-11-04"]);
});

test("an exact range that ends before it starts is refused, and the default window is read", () => {
  const range = resolveTraceRange(
    { range: "exact", from: "2026-11-04T00:00:00.000Z", to: "2026-11-03T00:00:00.000Z" },
    NOW,
  );
  assert.equal(range.preset, "7d");
});

test("withExactRange writes both instants in UTC and starts the list again", () => {
  assert.equal(
    withExactRange(
      "?facetModel=gpt&cursor=abc&peek=t1&range=7d",
      new Date("2026-11-03T09:15:00.000Z"),
      new Date("2026-11-04T18:45:00.000Z"),
    ),
    "?facetModel=gpt&range=exact&from=2026-11-03T09%3A15%3A00.000Z&to=2026-11-04T18%3A45%3A00.000Z",
  );
});

test("withExactRange puts two instants in order", () => {
  const search = withExactRange(
    "",
    new Date("2026-11-04T00:00:00.000Z"),
    new Date("2026-11-03T00:00:00.000Z"),
  );
  const params = new URLSearchParams(search);
  assert.deepEqual(
    [params.get("from"), params.get("to")],
    ["2026-11-03T00:00:00.000Z", "2026-11-04T00:00:00.000Z"],
  );
});

test("withQuickRange sets the preset, drops the instants and starts the list again", () => {
  assert.equal(
    withQuickRange("?range=exact&from=a&to=b&cursor=c&show=failed", "24h"),
    "?show=failed&range=24h",
  );
});

test("an old Sessions link with ?window= reads as the same range", () => {
  assert.equal(legacyWindowSearch("?window=24h&show=failed"), "?show=failed&range=24h");
  assert.equal(legacyWindowSearch("?window=30d"), "?range=30d");
  assert.equal(legacyWindowSearch("?window=7d"), "", "7 days is the default");
  assert.equal(legacyWindowSearch("?window=30d&range=14d"), "?range=14d", "a range wins");
  assert.equal(legacyWindowSearch("?show=failed"), null, "nothing to move");
});

test("the picker's inputs are UTC: a value reads back as the same instant", () => {
  const at = new Date("2026-11-03T09:15:00.000Z");
  assert.equal(toUtcInput(at), "2026-11-03T09:15");
  assert.equal(fromUtcInput("2026-11-03T09:15")?.toISOString(), at.toISOString());
  assert.equal(fromUtcInput("2026-11-03"), null);
  assert.equal(fromUtcInput("not a time"), null);
});

test("the picker's window names the interval every read of the tab uses", () => {
  const window = (params: Record<string, string>) =>
    traceTimeWindow(params, resolveTraceRange(params, NOW), NOW);
  const exact = window({
    range: "exact",
    from: "2026-11-03T09:15:00.000Z",
    to: "2026-11-04T18:45:00.000Z",
  });
  assert.equal(exact.preset, "exact");
  assert.deepEqual(
    [exact.since, exact.until],
    ["2026-11-03T09:15:00.000Z", "2026-11-04T18:45:00.000Z"],
  );
  assert.equal(traceTimeWindowLabel(exact), "Nov 3, 09:15 to Nov 4, 18:45 UTC");
  assert.equal(traceTimeWindowLabel(window({ range: "24h" })), "Last 24 hours");
  assert.equal(traceTimeWindowLabel(window({})), "Last 7 days");
  assert.equal(
    traceTimeWindowLabel(window({ range: "custom", from: "2026-11-08", to: "2026-11-08" })),
    "Today (UTC)",
  );
  assert.equal(
    traceTimeWindowLabel(window({ range: "custom", from: "2026-11-02", to: "2026-11-04" })),
    "Nov 2 to Nov 4",
  );
});

test("Last 24 hours selects turns by the same rule as an exact range and Explore", () => {
  assert.equal(resolveTraceListView({ range: "24h" }, NOW).queryOptions.summaryWindow, true);
  assert.equal(
    resolveTraceListView(
      { range: "exact", from: "2026-11-07T10:30:00.000Z", to: "2026-11-08T10:30:00.000Z" },
      NOW,
    ).queryOptions.summaryWindow,
    true,
  );
  assert.equal(resolveTraceListView({ range: "7d" }, NOW).queryOptions.summaryWindow, undefined);
});

test("a repeated range reads as its first value everywhere, the label included", () => {
  const params = { range: ["24h", "7d"] };
  const range = resolveTraceRange(params, NOW);
  assert.equal(range.since.toISOString(), "2026-11-07T10:30:00.000Z");
  assert.equal(traceTimeWindowLabel(traceTimeWindow(params, range, NOW)), "Last 24 hours");
});

test("an old link's unknown window is dropped, never read off the object's prototype", () => {
  assert.equal(legacyWindowSearch("?window=__proto__"), "");
  assert.equal(legacyWindowSearch("?window=toString&show=failed"), "?show=failed");
});
