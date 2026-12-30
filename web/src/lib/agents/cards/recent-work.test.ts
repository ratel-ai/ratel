import assert from "node:assert/strict";
import { test } from "node:test";
import { type FinishedCard, recentWork } from "@/lib/agents/cards/recent-work";

const NOW = new Date("2026-12-09T16:00:00.000Z");
const hoursAgo = (hours: number) => new Date(NOW.getTime() - hours * 3_600_000);

function card(overrides: Partial<FinishedCard> = {}): FinishedCard {
  return {
    id: "c1",
    projectId: "p1",
    threadId: "t1",
    kind: "proposal",
    title: "Alert when track_material_delivery fails",
    status: "resolved",
    outcome: "accepted",
    resolvedBy: "u2",
    resolvedByName: "Roby",
    resolvedAt: hoursAgo(2),
    failure: null,
    updatedAt: hoursAgo(2),
    action: { operationId: "change_scorer", params: {} },
    result: null,
    visual: null,
    severity: "medium",
    ...overrides,
  };
}

test("what the agent's cards came to, newest first, each with who did it", () => {
  const rows = recentWork(
    [
      card({ id: "a", resolvedAt: hoursAgo(5), updatedAt: hoursAgo(5) }),
      card({
        id: "b",
        outcome: "rejected",
        resolvedBy: "me",
        resolvedAt: hoursAgo(1),
        updatedAt: hoursAgo(1),
      }),
      card({
        id: "c",
        kind: "notification",
        status: "acknowledged",
        outcome: null,
        resolvedByName: null,
        resolvedBy: null,
      }),
      card({
        id: "d",
        status: "failed",
        outcome: "accepted",
        failure: "The alert name is taken.",
        resolvedAt: hoursAgo(3),
        updatedAt: hoursAgo(3),
      }),
    ],
    { viewer: "me", now: NOW },
  );
  assert.deepEqual(
    rows.map(({ id, came, done, tone }) => ({ id, came, done, tone })),
    [
      { id: "b", came: "dismissed", done: "Dismissed by you", tone: "neutral" },
      { id: "c", came: "read", done: "Read", tone: "neutral" },
      {
        id: "d",
        came: "failed",
        done: "Accepted by Roby, but it failed: The alert name is taken.",
        tone: "danger",
      },
      { id: "a", came: "applied", done: "Accepted and applied by Roby", tone: "success" },
    ],
  );
  assert.equal(rows[0]?.href, "/project/p1/agent?thread=t1");
  assert.equal(rows[0]?.at, hoursAgo(1).toISOString());
});

test("a fix's hand-off came to Handed off, never Accepted and applied", () => {
  const action = { operationId: "decide_fix_request", params: { outcome: "handed_off" } };
  const rows = recentWork(
    [
      card({ id: "h", action }),
      card({
        id: "f",
        action,
        status: "failed",
        failure: "The fix changed.",
        resolvedAt: hoursAgo(3),
      }),
    ],
    { viewer: "u2", now: NOW },
  );
  assert.deepEqual(
    rows.map(({ id, came, done, tone }) => ({ id, came, done, tone })),
    [
      { id: "h", came: "handed_off", done: "Handed off by you", tone: "success" },
      {
        id: "f",
        came: "failed",
        done: "The hand-off by you failed: The fix changed.",
        tone: "danger",
      },
    ],
  );
});

test("an Approve & publish came to the version it made live; a failed one says nothing went live", () => {
  const action = {
    operationId: "decide_fix_request",
    params: { requestId: "r1", outcome: "approved", publish: true },
  };
  const rows = recentWork(
    [
      card({
        id: "p",
        action,
        result: { published: { promptId: "x", promptName: "meridian-refunds", version: 2 } },
      }),
      card({
        id: "f",
        action,
        status: "failed",
        failure: "The live prompt changed.",
        resolvedAt: hoursAgo(3),
      }),
    ],
    { viewer: "u2", now: NOW },
  );
  assert.deepEqual(
    rows.map(({ id, came, done }) => ({ id, came, done })),
    [
      { id: "p", came: "applied", done: "Approved and published as meridian-refunds v2 by you" },
      {
        id: "f",
        came: "failed",
        done: "Approve & publish by you failed: The live prompt changed. Nothing was published.",
      },
    ],
  );
});

test("only finished cards of the last seven days, at most five", () => {
  const rows = recentWork(
    [
      card({ id: "open", status: "open", outcome: null }),
      card({ id: "applying", status: "applying" }),
      card({ id: "old", resolvedAt: hoursAgo(24 * 8), updatedAt: hoursAgo(24 * 8) }),
      ...Array.from({ length: 6 }, (_, i) => card({ id: `r${i}`, resolvedAt: hoursAgo(i + 1) })),
    ],
    { viewer: "me", now: NOW },
  );
  assert.deepEqual(
    rows.map((row) => row.id),
    ["r0", "r1", "r2", "r3", "r4"],
  );
});
