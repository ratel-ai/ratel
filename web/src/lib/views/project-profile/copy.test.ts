import assert from "node:assert/strict";
import { test } from "node:test";
import {
  askCopy,
  firstMessageFallback,
  mayCallNotCaptured,
  notMeasuredReason,
  readsAsRuns,
  wordsNotMeasured,
} from "@/lib/views/project-profile/copy";

/** What a page says where a message would be, from the content the traces hold (ADR-0020). */

test("runSteps off (no profile): every page keeps the words it had before #571", () => {
  assert.equal(askCopy(null), null);
  assert.equal(mayCallNotCaptured(null), true);
  assert.equal(firstMessageFallback(null), "Not captured");
  assert.equal(readsAsRuns(null), false);
  assert.equal(wordsNotMeasured(null), false);
});

test("no model call: there is no message in these traces, never 'not captured'", () => {
  const steps = { content: "none_by_design" } as const;
  assert.equal(askCopy(steps)?.title, "No message in these traces");
  assert.equal(mayCallNotCaptured(steps), false);
  assert.equal(firstMessageFallback(steps), "No message");
  assert.equal(readsAsRuns(steps), true, "no model call: runs on a time axis");
  assert.equal(wordsNotMeasured(steps), true);
  assert.match(notMeasuredReason(steps), /no model call/);
});

test("model calls without their words: capture is off, and it says so", () => {
  const off = { content: "structure_only" } as const;
  assert.equal(askCopy(off)?.absence, "turned_off");
  assert.equal(firstMessageFallback(off), "Not captured");
  assert.equal(readsAsRuns(off), false);
  assert.equal(askCopy({ content: "partial" })?.title, "This message wasn't captured");
});

test("the words are there: nothing to say", () => {
  assert.equal(askCopy({ content: "text" }), null);
  assert.equal(wordsNotMeasured({ content: "text" }), false);
});
