import assert from "node:assert/strict";
import { test } from "node:test";
import { contentSeen } from "@/lib/readings/trace-signals/run-steps/content";
import type { SetupFact, StoredSetup } from "@/lib/readings/trace-signals/setup-facts";

const fact = (key: SetupFact["key"], share: number): SetupFact => ({
  key,
  share,
  status: share > 0 ? "on" : "off",
});

const otel = (facts: SetupFact[]): StoredSetup => ({
  version: 1,
  lanes: { sdk: false, otel: true },
  facts,
});

test("tool calls and no model call: no message to capture, nothing asked for", () => {
  const setup = otel([
    fact("otel_tool_spans", 1),
    fact("otel_model_calls", 0),
    fact("otel_content", 0),
  ]);
  assert.equal(contentSeen(setup), "none_by_design");
});

test("model calls without their words: capture looks off, worth saying", () => {
  const setup = otel([fact("otel_model_calls", 1), fact("otel_content", 0)]);
  assert.equal(contentSeen(setup), "structure_only");
});

test("model calls with their words: text; some of them: partial", () => {
  assert.equal(contentSeen(otel([fact("otel_model_calls", 1), fact("otel_content", 1)])), "text");
  assert.equal(
    contentSeen(otel([fact("otel_model_calls", 1), fact("otel_content", 0.4)])),
    "partial",
  );
});

test("SDK turns that send the user's message read as text", () => {
  const setup: StoredSetup = {
    version: 1,
    lanes: { sdk: true, otel: false },
    facts: [fact("sdk_user_messages", 1)],
  };
  assert.equal(contentSeen(setup), "text");
});

test("nothing read: unknown, the pages read as before", () => {
  assert.equal(contentSeen(null), null);
  assert.equal(contentSeen({ version: 1, lanes: { sdk: false, otel: false }, facts: [] }), null);
});
