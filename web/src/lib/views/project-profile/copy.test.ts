import assert from "node:assert/strict";
import { test } from "node:test";
import { resolveProfile } from "@/lib/readings/trace-signals/project-profile";
import {
  askCopy,
  detectedLine,
  firstMessageFallback,
  mayCallNotCaptured,
  readsAsRuns,
  wordsNotMeasured,
} from "@/lib/views/project-profile/copy";

const AGENT_HOST = { watch: "agent_host", content: "none_by_design" } as const;
const TOOL_SERVER = { watch: "tool_server", content: "none_by_design" } as const;
const CONTENT_OFF = { watch: "conversational", content: "structure_only" } as const;
const PARTIAL = { watch: "conversational", content: "partial" } as const;
const CHAT = { watch: "conversational", content: "text" } as const;

test("only a chat whose words were turned off says not captured", () => {
  assert.equal(askCopy(CONTENT_OFF)?.absence, "turned_off");
  assert.match(askCopy(CONTENT_OFF)!.title, /isn't captured/);
  assert.equal(askCopy(PARTIAL)?.absence, "turned_off");
  assert.equal(mayCallNotCaptured(CONTENT_OFF), true);
  assert.equal(mayCallNotCaptured(AGENT_HOST), false);
  assert.equal(mayCallNotCaptured(TOOL_SERVER), false);
});

test("an agent host and a tool server say where the ask lives, never that it was lost", () => {
  for (const profile of [AGENT_HOST, TOOL_SERVER]) {
    const copy = askCopy(profile)!;
    assert.equal(copy.absence, "elsewhere");
    assert.doesNotMatch(`${copy.title} ${copy.detail}`, /not captured|isn't captured|turn it on/i);
  }
  assert.match(askCopy(AGENT_HOST)!.detail, /went to that agent/);
});

test("a chat with its words says nothing, and no profile keeps today's copy", () => {
  assert.equal(askCopy(CHAT), null);
  assert.equal(askCopy(null), null);
  assert.equal(mayCallNotCaptured(null), true);
  assert.equal(firstMessageFallback(null), "Not captured");
});

test("the Sessions list names what a run is when no message arrived", () => {
  assert.equal(firstMessageFallback(AGENT_HOST), "Agent run");
  assert.equal(firstMessageFallback(TOOL_SERVER), "Tool call");
  assert.equal(firstMessageFallback(CONTENT_OFF), "Not captured");
});

test("runs, not a chat, for tool providers; words not measured without words", () => {
  assert.equal(readsAsRuns(AGENT_HOST), true);
  assert.equal(readsAsRuns(TOOL_SERVER), true);
  assert.equal(readsAsRuns(CONTENT_OFF), false);
  assert.equal(readsAsRuns(null), false);
  assert.equal(wordsNotMeasured(AGENT_HOST), true);
  assert.equal(wordsNotMeasured(CONTENT_OFF), true);
  assert.equal(wordsNotMeasured(PARTIAL), false);
  assert.equal(wordsNotMeasured(null), false);
});

test("the detected line says what was detected and what was set over it, without em dashes", () => {
  assert.equal(
    detectedLine(resolveProfile(AGENT_HOST, null)),
    "Detected as Agent host · No words here by design.",
  );
  const set = detectedLine(resolveProfile(AGENT_HOST, { watch: "tool_server", content: null }));
  assert.equal(
    set,
    "Set to Tool server · No words here by design. Detected as Agent host · No words here by design.",
  );
  assert.equal(set.includes(String.fromCharCode(0x2014)), false, "no em dash");
});

test("no kind (flows): traces without a model call say there is no message, never 'not captured'", () => {
  const steps = { watch: null, content: "none_by_design" } as const;
  assert.equal(askCopy(steps)?.title, "No message in these traces");
  assert.equal(mayCallNotCaptured(steps), false);
  assert.equal(firstMessageFallback(steps), "No message");
  assert.equal(readsAsRuns(steps), true, "no model call: runs on a time axis, read from the steps");
  assert.equal(wordsNotMeasured(steps), true);
  assert.equal(
    detectedLine({ ...steps, detected: null, overridden: false }),
    null,
    "no kind to name",
  );
});

test("no kind (flows): model calls without their words still say capture is off", () => {
  const off = { watch: null, content: "structure_only" } as const;
  assert.equal(askCopy(off)?.absence, "turned_off");
  assert.equal(firstMessageFallback(off), "Not captured");
  assert.equal(readsAsRuns(off), false);
  assert.equal(
    askCopy({ watch: null, content: "text" }),
    null,
    "the words are there: nothing to say",
  );
});
