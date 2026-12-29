import assert from "node:assert/strict";
import { test } from "node:test";
import { sessionsHeader, sessionsTab } from "@/components/console/traces-sessions/SessionListPage";
import { logsHeader, logsTab } from "./logs/logs-v2";
import { runsHeader, runsTab } from "./runs-v2";
import { spansHeader, spansTab } from "./spans/spans-v2";

/** Each tab's header and body resolve the address in one function (`runsTab` and the others). */

const NOW = new Date("2026-12-29T11:20:30.456Z");
const START = "2026-12-15T11:20:30.456Z";
const HISTORY = { days: 14, organization: { id: "org_1", slug: "acme" } };
const TABS = { sessionsHeader, runsHeader, spansHeader, logsHeader };

test("no tab of Traces opens a window before the history, whatever the address asks", () => {
  for (const [name, header] of Object.entries(TABS)) {
    for (const address of [
      { range: "12m" },
      { range: "custom", from: "2026-01-01", to: "2026-12-29" },
      { range: "exact", from: "2026-01-01T00:00:00.000Z", to: "2026-02-01T00:00:00.000Z" },
    ]) {
      const { timeWindow, exploreHref } = header("p", address, NOW, HISTORY);
      assert.equal(timeWindow.since, START, name);
      assert.equal(timeWindow.history?.limited, true, name);
      assert.ok(exploreHref.includes(encodeURIComponent(START)), `${name}: ${exploreHref}`);
    }
  }
});

test("the list of each tab reads no record before the history", () => {
  const address = { range: "12m", name: "checkout" };
  const reads = {
    sessions: sessionsTab(address, NOW, HISTORY).range.since,
    turns: runsTab(address, NOW, HISTORY).view.queryOptions.since,
    spans: spansTab(address, NOW, HISTORY).view.queryOptions.since,
    logs: logsTab(address, NOW, HISTORY).view.queryOptions.since,
  };
  for (const [tab, since] of Object.entries(reads)) assert.equal(since?.toISOString(), START, tab);
});

test("without a limit the tabs open what the address asks", () => {
  for (const header of Object.values(TABS)) {
    const { timeWindow } = header("p", { range: "30d" }, NOW, null);
    assert.equal(timeWindow.since, "2026-11-30T00:00:00.000Z");
    assert.equal(timeWindow.history, undefined);
  }
});
