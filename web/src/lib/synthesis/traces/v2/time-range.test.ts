import assert from "node:assert/strict";
import { test } from "node:test";
import { resolveWidgetRange } from "@/lib/views/dashboards/range";
import { resolveTraceListView, resolveTraceRange } from "../view";
import {
  applyTimeFields,
  legacyWindowSearch,
  searchQuickRanges,
  TRACE_QUICK_RANGES,
  traceTimeWindow,
  traceTimeWindowLabel,
  withExactRange,
  withQuickRange,
  withRelativeRange,
} from "./time-range";

/** RTL-25: one time picker for every Traces tab, on one resolved interval. */

const NOW = new Date("2026-11-08T10:30:00.000Z");

test("the quick ranges are Grafana's relative ones, then the day presets", () => {
  assert.deepEqual(
    TRACE_QUICK_RANGES.map((range) => range.preset ?? `${range.from}..${range.to}`),
    [
      "now-5m..now",
      "now-15m..now",
      "now-30m..now",
      "now-1h..now",
      "now-3h..now",
      "now-6h..now",
      "now-12h..now",
      "now-24h..now",
      "now/d..now",
      "now/d..now/d",
      "now-1d/d..now-1d/d",
      "now/w..now",
      "7d",
      "14d",
      "30d",
      "3m",
      "12m",
    ],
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
    withQuickRange("?range=exact&from=a&to=b&cursor=c&show=failed", {
      label: "Last 14 days",
      preset: "14d",
    }),
    "?show=failed&range=14d",
  );
  assert.equal(
    withQuickRange("?range=7d&show=failed", { label: "Last 6 hours", from: "now-6h", to: "now" }),
    "?show=failed&from=now-6h&to=now",
  );
});

test("an old Sessions link with ?window= reads as the same range", () => {
  assert.equal(legacyWindowSearch("?window=24h&show=failed"), "?show=failed&range=24h");
  assert.equal(legacyWindowSearch("?window=30d"), "?range=30d");
  assert.equal(legacyWindowSearch("?window=7d"), "", "7 days is the default");
  assert.equal(legacyWindowSearch("?window=30d&range=14d"), "?range=14d", "a range wins");
  assert.equal(legacyWindowSearch("?show=failed"), null, "nothing to move");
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
  assert.equal(traceTimeWindowLabel(exact), "Nov 3, 09:15 to Nov 4, 18:45");
  assert.equal(traceTimeWindowLabel(window({ range: "24h" })), "Last 24 hours");
  assert.equal(traceTimeWindowLabel(window({})), "Last 7 days");
  assert.equal(
    traceTimeWindowLabel(window({ range: "custom", from: "2026-11-08", to: "2026-11-08" })),
    "Today",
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

test("a relative range reads From and To against now, and keeps them relative (RTL-25)", () => {
  const params = { from: "now-6h", to: "now" };
  const range = resolveTraceRange(params, NOW);
  assert.equal(range.since.toISOString(), "2026-11-08T04:30:00.000Z");
  assert.equal(range.until.toISOString(), "2026-11-08T10:30:00.000Z");
  const window = traceTimeWindow(params, range, NOW);
  assert.equal(window.preset, "relative");
  assert.deepEqual([window.fromText, window.toText], ["now-6h", "now"]);
  assert.equal(traceTimeWindowLabel(window), "Last 6 hours");
  const yesterday = { from: "now-1d/d", to: "now-1d/d" };
  const day = resolveTraceRange(yesterday, NOW);
  assert.deepEqual(
    [day.since.toISOString(), day.until.toISOString()],
    ["2026-11-07T00:00:00.000Z", "2026-11-08T00:00:00.000Z"],
    "a To rounds to the end of its period",
  );
  assert.equal(traceTimeWindowLabel(traceTimeWindow(yesterday, day, NOW)), "Yesterday");
  const odd = { from: "now-90m", to: "now-30m" };
  assert.equal(
    traceTimeWindowLabel(traceTimeWindow(odd, resolveTraceRange(odd, NOW), NOW)),
    "now-90m to now-30m",
  );
});

test("a relative range that ends before it starts, or does not parse, reads as the default", () => {
  assert.equal(resolveTraceRange({ from: "now", to: "now-6h" }, NOW).preset, "7d");
  assert.equal(resolveTraceRange({ from: "now-6x", to: "now" }, NOW).preset, "7d");
  assert.equal(
    resolveTraceRange({ range: "custom", from: "2026-11-02", to: "2026-11-04" }, NOW).from,
    "2026-11-02",
    "custom days are still days",
  );
});

test("the old Last 24 hours link reads as now-24h to now", () => {
  const params = { range: "24h" };
  const window = traceTimeWindow(params, resolveTraceRange(params, NOW), NOW);
  assert.equal(window.preset, "relative");
  assert.deepEqual([window.fromText, window.toText], ["now-24h", "now"]);
  assert.equal(traceTimeWindowLabel(window), "Last 24 hours");
});

test("withRelativeRange writes From and To and starts the list again", () => {
  assert.equal(
    withRelativeRange("?range=7d&cursor=c&facetModel=gpt", "now-6h", "now"),
    "?facetModel=gpt&from=now-6h&to=now",
  );
});

test("the quick ranges can be searched by their name or their From", () => {
  assert.deepEqual(
    searchQuickRanges("hour").map((range) => range.label),
    ["Last 1 hour", "Last 3 hours", "Last 6 hours", "Last 12 hours", "Last 24 hours"],
  );
  assert.deepEqual(
    searchQuickRanges("now/d").map((range) => range.label),
    ["Today so far", "Today"],
  );
});

test("the From and To fields: two absolute times are an exact UTC range, a relative one stays relative", () => {
  assert.deepEqual(applyTimeFields("?cursor=c", "2026-11-03 09:15", "2026-11-04 18:45", NOW), {
    search: "?range=exact&from=2026-11-03T09%3A15%3A00.000Z&to=2026-11-04T18%3A45%3A00.000Z",
  });
  assert.deepEqual(applyTimeFields("", "now-6h", "now", NOW), { search: "?from=now-6h&to=now" });
  assert.deepEqual(applyTimeFields("", "2026-11-08 00:00", "now", NOW), {
    search: "?from=2026-11-08T00%3A00%3A00.000Z&to=now",
  });
  assert.deepEqual(applyTimeFields("", "now", "now-6h", NOW), { error: "To must be after From." });
  assert.deepEqual(applyTimeFields("", "now-6x", "now", NOW), {
    error: "From is not a time. Try now-6h or 2026-12-09 06:00.",
  });
  assert.deepEqual(applyTimeFields("", "now-1h", "", NOW), {
    error: "To is not a time. Try now or 2026-12-10 18:00.",
  });
});

test("a mixed range, absolute From and relative To, resolves to the same instants it shows", () => {
  const params = { from: "2026-11-08T00:00:00.000Z", to: "now" };
  const range = resolveTraceRange(params, NOW);
  assert.deepEqual(
    [range.since.toISOString(), range.until.toISOString()],
    ["2026-11-08T00:00:00.000Z", "2026-11-08T10:30:00.000Z"],
  );
  assert.equal(traceTimeWindow(params, range, NOW).preset, "relative");
});

test("Explore gets a relative range as its two instants, not the days around them", () => {
  const widget = resolveWidgetRange({ from: "now-6h", to: "now" }, NOW);
  assert.deepEqual(
    [widget.preset, widget.from, widget.to],
    ["exact", "2026-11-08T04:30:00.000Z", "2026-11-08T10:30:00.000Z"],
  );
});

test("a relative range the server cannot read is never labelled as if it were read", () => {
  for (const params of [
    { from: "now-2y", to: "now" },
    { from: "now", to: "now-1h" },
    { from: "now-6x", to: "now" },
  ]) {
    const range = resolveTraceRange(params, NOW);
    const window = traceTimeWindow(params, range, NOW);
    assert.equal(range.preset, "7d");
    assert.equal(traceTimeWindowLabel(window), "Last 7 days", JSON.stringify(params));
  }
  assert.deepEqual(applyTimeFields("", "now-2y", "now", NOW), {
    error: "The range is longer than 372 days. Pick a shorter one.",
  });
});

test("Today on a day window says Today; the picker names the time zone beside it", () => {
  const params = { range: "custom", from: "2026-11-08", to: "2026-11-08" };
  assert.equal(
    traceTimeWindowLabel(traceTimeWindow(params, resolveTraceRange(params, NOW), NOW)),
    "Today",
  );
});

test("an old window link does not override a relative range", () => {
  assert.equal(legacyWindowSearch("?window=30d&from=now-6h&to=now"), "?from=now-6h&to=now");
});
