import assert from "node:assert/strict";
import { test } from "node:test";
import type { HintKind } from "./notes";
import {
  arrivedCard,
  clockLeft,
  exploreRun,
  HINT_KINDS,
  HINTS,
  hintAllowed,
  hintOnce,
  hintSeenKey,
  hintWords,
  pauseClock,
  resumeClock,
  startClock,
  TOAST_MIN_MS,
  TOAST_MS,
  toastHeading,
} from "./notes";

const gate = {
  tucked: true,
  open: false,
  cards: 0,
  toast: false,
  firstHide: false,
  seen: false,
  view: { shown: [], dismissed: false },
};

test("a hint shows only while the widget is tucked away, closed, and nothing else talks", () => {
  assert.equal(hintAllowed("trace-failed", gate), true);
  assert.equal(hintAllowed("trace-failed", { ...gate, tucked: false }), false);
  assert.equal(hintAllowed("trace-failed", { ...gate, open: true }), false);
  // The first-hide hint says how to come back first.
  assert.equal(hintAllowed("trace-failed", { ...gate, firstHide: true }), false);
});

test("the cards win: no hint while cards wait or the card toast shows", () => {
  assert.equal(hintAllowed("trace-failed", { ...gate, cards: 1 }), false);
  assert.equal(hintAllowed("trace-failed", { ...gate, toast: true }), false);
});

test("a hint shows once per page type, and one hint at most on one page view", () => {
  assert.equal(hintAllowed("trace-failed", { ...gate, seen: true }), false);
  assert.equal(
    hintAllowed("trace-failed", {
      ...gate,
      view: { shown: ["dashboard-empty"], dismissed: false },
    }),
    false,
  );
  assert.equal(hintSeenKey("explore"), "ratel:agent:hint-seen:explore");
  assert.equal(new Set(HINT_KINDS.map(hintSeenKey)).size, HINT_KINDS.length);
});

test("each hint has its words and the prompt it puts in the box, not sent", () => {
  assert.deepEqual(HINTS.explore, {
    text: "Need help with this query? ⌘E asks the agent.",
    prompt: "Help me with this query.",
  });
  assert.equal(HINTS["trace-failed"].prompt, "Why did this trace fail?");
  assert.equal(HINTS["eval-failed"].prompt, "What broke in this eval run?");
  assert.equal(HINTS["dashboard-empty"].prompt, "Build this dashboard for me.");
});

test("a hint's key is drawn as a key, Ctrl+E outside macOS", () => {
  assert.deepEqual(hintWords("explore", "⌘"), {
    before: "Need help with this query?",
    key: "⌘E",
    after: "asks the agent.",
  });
  assert.deepEqual(hintWords("trace-failed", "Ctrl+"), {
    before: "",
    key: "Ctrl+E",
    after: "asks the agent why this failed.",
  });
});

test("Explore offers its hint after the second run of a changed query, once", () => {
  let step = exploreRun({ last: null, runs: 0 }, "q1");
  // The query the page opened with is no run of the member's.
  assert.equal(step.offer, false);
  step = exploreRun(step.next, "q1");
  assert.deepEqual([step.next.runs, step.offer], [0, false]);
  step = exploreRun(step.next, "q2");
  assert.deepEqual([step.next.runs, step.offer], [1, false]);
  step = exploreRun(step.next, "q3");
  assert.deepEqual([step.next.runs, step.offer], [2, true]);
  step = exploreRun(step.next, "q4");
  assert.deepEqual([step.next.runs, step.offer], [3, false]);
});

test("the card toast is for a card that lands while tucked away, the newest only", () => {
  const was = (ids: string[], tucked = true, loaded = true) => ({ ids, tucked, loaded });
  assert.equal(arrivedCard(was(["a"]), was(["c", "b", "a"])), "c");
  assert.equal(arrivedCard(was(["a"]), was(["a"])), null);
  // The cards that waited at page load are the edge's to tell.
  assert.equal(arrivedCard(was([], true, false), was(["a", "b"])), null);
  // The pill tells about a card that lands while it shows.
  assert.equal(arrivedCard(was(["a"]), was(["b", "a"], false)), null);
});

test("the toast's clock runs 5 s, pauses under the pointer, and gives at least 1.5 s again", () => {
  let clock = startClock(TOAST_MS, 1_000);
  assert.equal(clockLeft(clock, 2_000), 4_000);
  clock = pauseClock(clock, 2_000);
  assert.equal(clockLeft(clock, 60_000), 4_000);
  clock = resumeClock(clock, 60_000);
  assert.equal(clockLeft(clock, 61_000), 3_000);
  // Paused near its end, it still shows a while once the pointer leaves.
  const late = pauseClock(startClock(TOAST_MS, 0), 4_900);
  assert.equal(clockLeft(resumeClock(late, 10_000), 10_000), TOAST_MIN_MS);
});

test("Explore offers its hint on each page view, never kept as seen", () => {
  assert.equal(hintAllowed("explore-open", { ...gate, seen: true }), true);
  assert.deepEqual([hintOnce("explore-failed"), hintOnce("trace-failed")], [false, true]);
  assert.equal(
    hintAllowed("explore-open", { ...gate, view: { shown: ["explore-open"], dismissed: false } }),
    false,
  );
});

test("after the open hint, a failed query or the second change may show, the first one only", () => {
  const after = (shown: HintKind[]) => ({ ...gate, view: { shown, dismissed: false } });
  assert.equal(hintAllowed("explore-failed", after(["explore-open"])), true);
  assert.equal(hintAllowed("explore", after(["explore-open"])), true);
  assert.equal(hintAllowed("explore", after(["explore-open", "explore-failed"])), false);
  assert.equal(hintAllowed("explore-failed", after(["explore"])), false);
});

test("x on an Explore hint ends Explore's hints for the page view; the cards still win", () => {
  const dismissed = { ...gate, view: { shown: ["explore-open" as HintKind], dismissed: true } };
  assert.equal(hintAllowed("explore-failed", dismissed), false);
  assert.equal(hintAllowed("explore-failed", { ...gate, cards: 1 }), false);
  assert.equal(hintAllowed("explore-failed", { ...gate, toast: true }), false);
});

test("Explore's hints say what helps now, and what the box opens with", () => {
  assert.deepEqual(HINTS["explore-open"], {
    text: "⌘E asks the agent to help you write a query.",
    prompt: "Help me write a query.",
  });
  assert.deepEqual(HINTS["explore-failed"], {
    text: "Query failed? ⌘E asks the agent to fix it.",
    prompt: "This query failed. Help me fix it.",
  });
});

test("the toast says how many cards wait", () => {
  assert.equal(toastHeading(1), "A card waits");
  assert.equal(toastHeading(2), "2 cards wait");
});
