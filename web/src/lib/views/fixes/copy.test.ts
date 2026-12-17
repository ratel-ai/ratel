import assert from "node:assert/strict";
import { test } from "node:test";
import { fixShortTitle, fixTitle, handoffOf } from "@/lib/views/fixes/copy";
import { compactEffect, effectDirection, effectLine } from "@/lib/views/fixes/effect";
import { FIX_KINDS } from "@/lib/views/fixes/kinds";

/** Words the product never shows (DESIGN.md, The product's nouns). */
const FORBIDDEN = /workflow|tool craft|suggestion|proposal|signal|craft|topic|jev|bm25|\u2014/i;

test("a short title is verb first and leaves every name to the pins beside it", () => {
  const context = {
    tools: ["lookup_order", "find_task", "assign_task"],
    task: "Hand a task over",
    topic: "Order status",
    ask: null,
    count: null,
    topK: null,
  };
  for (const kind of FIX_KINDS) {
    const short = fixShortTitle(kind, context);
    for (const name of [...context.tools, context.task, context.topic])
      assert.ok(!short.includes(name), `${kind}: ${short}`);
    assert.doesNotMatch(short, FORBIDDEN, short);
    assert.equal(short[0], short[0]!.toUpperCase(), short);
    // One line in a row: never a sentence.
    assert.ok(!/[.!?]$/.test(short) && short.length <= 40, `${kind}: ${short}`);
  }
});

test("a short title keeps its counts", () => {
  assert.equal(fixShortTitle("merge", { tools: ["a", "b"] }), "Merge 2 tools into one");
  assert.equal(
    fixShortTitle("combine", { tools: ["a", "b", "c"] }),
    "Combine 3 steps into one tool",
  );
  assert.equal(fixShortTitle("retire", { tools: ["a"], count: 18 }), "Retire 18 tools nobody uses");
  assert.equal(fixShortTitle("retire", { tools: ["a"] }), "Retire a tool");
  assert.equal(fixShortTitle("tell-apart", { tools: ["a", "b"] }), "Tell 2 tools apart");
  assert.equal(fixShortTitle("skill", { tools: ["a", "b"] }), "Add a skill for 2 steps");
  // A setting has no names to leave out: it says its numbers.
  assert.equal(
    fixShortTitle("fewer-results", { tools: [], topK: { from: 10, to: 5 } }),
    fixTitle("fewer-results", { tools: [], topK: { from: 10, to: 5 } }),
  );
});

test("an effect chip becomes one compact figure and its unit", () => {
  const cases: [string, string, string][] = [
    ["3 calls → 1", "3 → 1", "calls"],
    ["2.4 calls → 1", "2.4 → 1", "calls"],
    ["−1 failed call", "−1", "failed call"],
    ["−1 call", "−1", "call"],
    ["−1 tool in every list", "−1", "tool per list"],
    ["−436 model calls total", "−436", "model calls"],
    ["−1.2 s waiting", "−1.2 s", "waiting"],
    ["−686 ms/turn waiting", "−686 ms", "waiting per turn"],
    ["−2 s waiting (−38%)", "−2 s", "waiting"],
    ["−302k tokens total", "−302k", "tokens"],
    ["−$1.19 total", "−$1.19", ""],
    ["1 step", "1", "step"],
  ];
  for (const [text, figure, unit] of cases)
    assert.deepEqual(compactEffect(text), { figure, unit }, text);
  // Words without a number stay whole.
  assert.deepEqual(compactEffect("same calls, one step"), {
    figure: "same calls, one step",
    unit: "",
  });
});

test("the line a row shows, and which way the figure goes", () => {
  assert.equal(effectLine({ figure: "3 → 1", unit: "calls" }), "3 → 1 calls");
  assert.equal(effectLine({ figure: "No change", unit: "" }), "No change");
  assert.equal(effectDirection("3 → 1"), "down");
  assert.equal(effectDirection("−1"), "down");
  assert.equal(effectDirection("+40 pts"), "up");
  assert.equal(effectDirection("No change"), null);
});

test("a hand-off copies the fix's own prompt, or else its title, why and how to read it in Ratel", () => {
  const own = handoffOf(
    {
      id: "craft:1",
      title: "Merge a and b",
      why: "Called together.",
      actions: { copy: { label: "Copy prompt", text: "Do it." } },
    },
    "p1",
  );
  assert.deepEqual(own, { label: "Copy prompt", text: "Do it." });
  const built = handoffOf(
    { id: "issue:9", title: "Make x fail clearly", why: "Fails on 12%.", actions: { copy: null } },
    "p1",
  );
  assert.equal(built.label, "Copy prompt");
  assert.match(built.text, /Make x fail clearly/);
  assert.match(built.text, /Fails on 12%\./);
  assert.match(built.text, /get_fix/);
  assert.match(built.text, /issue:9/);
  assert.match(built.text, /p1/);
});
