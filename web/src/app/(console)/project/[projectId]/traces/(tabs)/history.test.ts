import assert from "node:assert/strict";
import { test } from "node:test";
import { sessionsHeader } from "@/components/console/traces-sessions/SessionListPage";
import { logsHeader } from "./logs/logs-v2";
import { runsHeader } from "./runs-v2";
import { spansHeader } from "./spans/spans-v2";

/** Each tab's header and body resolve the address in one function: this reads it at the header. */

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

test("without a limit the tabs open what the address asks", () => {
  for (const header of Object.values(TABS)) {
    const { timeWindow } = header("p", { range: "30d" }, NOW, null);
    assert.equal(timeWindow.since, "2026-11-30T00:00:00.000Z");
    assert.equal(timeWindow.history, undefined);
  }
});
