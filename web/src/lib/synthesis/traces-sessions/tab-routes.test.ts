import assert from "node:assert/strict";
import { test } from "node:test";
import type { HistoryDays } from "@/lib/synthesis/traces/v2/history-limit";
import { sessionsPageResponse, tabSummaryResponse } from "./tab-routes";

/** The API of the Traces tabs never reads before the organization's history (`traceHistoryDays`). */

const DAY = 86_400_000;
const OLD_ADDRESSES = [
  "scope=list&range=12m",
  "scope=list&range=exact&from=2020-01-01T00:00:00.000Z&to=2020-02-01T00:00:00.000Z",
  "scope=list&from=now-90d&to=now",
  "window=30d",
];

function member(historyDays: HistoryDays) {
  return {
    dbConfigured: () => true,
    getSession: async () => ({ userId: "u" }),
    findProject: async () => ({ projectId: "p", organizationId: "o", historyDays }),
    setLogContext: () => {},
  };
}

/** Where the two reads of an address start, as days before now. */
async function daysRead(address: string, historyDays: HistoryDays) {
  const read: Record<string, Date> = {};
  const query = new URLSearchParams(address);
  await tabSummaryResponse("p", query, {
    ...member(historyDays),
    loadSummary: async (_project, tab, timeframe) => {
      if (typeof timeframe === "object") read.summary = timeframe.since;
      return { status: "unavailable", tab, window: null };
    },
  });
  await sessionsPageResponse("p", query, {
    ...member(historyDays),
    loadPage: async (_project, { since }) => {
      read.sessions = since;
      return { items: [], nextCursor: null };
    },
  });
  return Object.fromEntries(
    Object.entries(read).map(([name, since]) => [name, (Date.now() - since.getTime()) / DAY]),
  );
}

test("an old address reads no more than the history of the organization", async () => {
  for (const address of OLD_ADDRESSES) {
    const read = await daysRead(address, 14);
    assert.ok(read.summary !== undefined && read.sessions !== undefined, address);
    for (const days of Object.values(read)) assert.ok(days < 14.001, `${address}: ${days} days`);
  }
});

test("with no limit an old address reads what it asks for", async () => {
  const read = await daysRead("scope=list&from=now-90d&to=now", null);
  assert.ok(read.summary > 89 && read.sessions > 89);
});
