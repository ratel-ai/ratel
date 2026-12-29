import assert from "node:assert/strict";
import { test } from "node:test";
import { resolveTraceRange, type TraceListSearchParams } from "@/lib/synthesis/traces/view";
import {
  historyDaysOf,
  historyLine,
  limitTimeWindow,
  limitTraceParams,
  rangeBeforeHistory,
  withHistory,
  withinHistory,
} from "./history-limit";
import { traceTimeWindow, traceTimeWindowLabel } from "./time-range";

const NOW = new Date("2026-12-29T11:20:30.456Z");
const START = "2026-12-15T11:20:30.456Z";
const DAY = 86_400_000;
const ORGANIZATION = { id: "org_1", slug: "acme" };

/** The range of an address under a 14-day limit, and the picker's window. */
function limited(address: TraceListSearchParams, days: number | null = 14) {
  const { params, limited } = limitTraceParams(address, days, NOW);
  const range = resolveTraceRange(params, NOW);
  const history = days === null ? null : { days, organization: ORGANIZATION };
  const window = withHistory(traceTimeWindow(params, range, NOW), history, limited, NOW);
  return { params, limited, range, window };
}

test("absent or infinite is no limit", () => {
  assert.equal(historyDaysOf({}), null);
  assert.equal(historyDaysOf({ traceHistoryDays: Number.POSITIVE_INFINITY }), null);
  assert.equal(historyDaysOf({ traceHistoryDays: 14 }), 14);
  const address = { range: "12m", name: "x" };
  const open = limited(address, null);
  assert.equal(open.params, address);
  assert.equal(open.window.history, undefined);
});

test("a range inside the history is not touched, the preset of the same length included", () => {
  for (const address of [{}, { range: "14d" }, { from: "now-14d", to: "now" }]) {
    const { params, limited: changed, window } = limited(address);
    assert.equal(params, address);
    assert.equal(changed, false);
    assert.equal(historyLine(window), null);
  }
  // Exactly the whole history: a wider window shows no more.
  assert.equal(limited({ from: "now-14d", to: "now" }).window.history?.atStart, true);
  assert.equal(limited({ range: "7d" }).window.history?.atStart, false);
});

test("a range up to now that starts before the history reads the last days, and says so", () => {
  for (const address of [
    { range: "30d" },
    { range: "12m" },
    { from: "now-20d", to: "now" },
    { range: "custom", from: "2026-11-01", to: "2026-12-29" },
  ]) {
    const { range, window } = limited(address);
    assert.equal(range.since.toISOString(), START);
    assert.equal(historyLine(window), "Showing the last 14 days.");
    assert.equal(traceTimeWindowLabel(window), "Last 14 days");
    assert.deepEqual([window.fromText, window.toText], ["now-14d", "now"]);
  }
});

test("a range that ends inside the history keeps its end", () => {
  const { range, window } = limited({ range: "custom", from: "2026-12-01", to: "2026-12-20" });
  assert.equal(range.since.toISOString(), START);
  assert.equal(range.until.toISOString(), "2026-12-21T00:00:00.000Z");
  assert.equal(historyLine(window), "History goes back 14 days.");
});

test("a range that ends before the history becomes the whole history", () => {
  const { range } = limited({ range: "custom", from: "2026-06-01", to: "2026-06-02" });
  assert.equal(range.since.toISOString(), START);
  assert.equal(range.until.toISOString(), NOW.toISOString());
});

test("a picked range is older history only when it starts before the limit", () => {
  assert.equal(rangeBeforeHistory("?range=14d", 14, NOW), null);
  assert.equal(rangeBeforeHistory("?from=now-6h&to=now", 14, NOW), null);
  assert.equal(
    rangeBeforeHistory("?range=30d", 14, NOW)?.since.toISOString(),
    "2026-11-30T00:00:00.000Z",
  );
});

test("a history longer than the longest window still gives a window that the pages read", () => {
  const { range } = limited({ range: "custom", from: "2024-01-01", to: "2024-01-02" }, 400);
  assert.equal(range.until.toISOString(), NOW.toISOString());
  assert.equal(range.since.getTime(), NOW.getTime() - 372 * DAY);
});

test("the other parameters of the address stay", () => {
  assert.equal(limited({ range: "30d", name: "checkout" }).params.name, "checkout");
});

test("the latest record older than the history is not told", () => {
  assert.equal(withinHistory("2026-12-01T00:00:00.000Z", 14, NOW), null);
  assert.equal(withinHistory("2026-12-28T00:00:00.000Z", 14, NOW), "2026-12-28T00:00:00.000Z");
  assert.equal(withinHistory("2020-01-01T00:00:00.000Z", null, NOW), "2020-01-01T00:00:00.000Z");
});

test("property: no window starts before the history, and a window is changed only when it did", () => {
  let seed = 7;
  const random = () => {
    seed = (seed * 48_271) % 2_147_483_647;
    return seed / 2_147_483_647;
  };
  for (let run = 0; run < 500; run += 1) {
    const days = Math.floor(random() * 60);
    const now = new Date(NOW.getTime() + Math.floor((random() - 0.5) * 800 * DAY));
    const since = new Date(now.getTime() - Math.floor((random() * 1.2 - 0.1) * 100 * DAY));
    const until = new Date(since.getTime() + Math.floor(random() * 100 * DAY));
    const start = now.getTime() - days * DAY;
    const window = limitTimeWindow({ since, until }, days, now);
    assert.ok(window.since.getTime() >= start);
    assert.ok(window.until.getTime() >= window.since.getTime());
    assert.equal(window.limited, since.getTime() < start);
    if (!window.limited) assert.deepEqual([window.since, window.until], [since, until]);

    // The address of a tab, read again by the server, gives the same window.
    const address = { range: "exact", from: since.toISOString(), to: until.toISOString() };
    const { params } = limitTraceParams(address, days, now);
    const read = resolveTraceRange(params, now);
    assert.deepEqual([read.since, read.until], [window.since, window.until]);
  }
});
