import assert from "node:assert/strict";
import { test } from "node:test";
import { hintPrompt } from "./hint-prompts";
import { HINTS } from "./notes";

test("each prompt names the real thing in view", () => {
  assert.equal(hintPrompt("explore-open", { title: "Traces" }), "Help me write a query.");
  assert.equal(
    hintPrompt("explore-failed", {
      title: "Traces",
      error: "The table tracez is not an RQL table.",
    }),
    'The query of the "Traces" panel failed: The table tracez is not an RQL table. Help me fix it.',
  );
  assert.equal(
    hintPrompt("explore", { title: "Errors by day" }),
    'Help me with the query of the "Errors by day" panel.',
  );
  assert.equal(
    hintPrompt("trace-failed", { id: "2eaad24928693303e4cbbdd012da13c2", error: "ToolTimeout" }),
    "Why did trace 2eaad249 fail? The error is ToolTimeout.",
  );
  assert.equal(
    hintPrompt("eval-failed", { id: "4f1c2d9a-77aa-4bb1-9e2e-0c1d2e3f4a5b", title: "Refund flow" }),
    'What broke in run 4f1c2d9a of "Refund flow"?',
  );
  assert.equal(
    hintPrompt("dashboard-empty", { title: "Support costs" }),
    'Build the "Support costs" dashboard for me.',
  );
});

test("a missing value falls back to the generic prompt", () => {
  for (const kind of ["explore-failed", "explore", "dashboard-empty", "eval-failed"] as const) {
    assert.equal(hintPrompt(kind, undefined), HINTS[kind].prompt, kind);
    assert.equal(hintPrompt(kind, { title: "  " }), HINTS[kind].prompt, kind);
  }
  assert.equal(hintPrompt("trace-failed", {}), HINTS["trace-failed"].prompt);
  // A failed query with no error text still names its panel.
  assert.equal(
    hintPrompt("explore-failed", { title: "Traces" }),
    'The query of the "Traces" panel failed. Help me fix it.',
  );
  assert.equal(hintPrompt("trace-failed", { id: "abc" }), "Why did trace abc fail?");
});

test("long values are cut: a title to 60, an error to its first line and 120, an id to 8", () => {
  const title = "x".repeat(80);
  assert.equal(
    hintPrompt("dashboard-empty", { title }),
    `Build the "${"x".repeat(59)}…" dashboard for me.`,
  );
  const error = `${"e".repeat(150)}\n    at compile (rql.ts:12)`;
  assert.equal(
    hintPrompt("explore-failed", { title: "T", error }),
    `The query of the "T" panel failed: ${"e".repeat(119)}…. Help me fix it.`,
  );
  // A message that ends its sentence does not get a second full stop.
  assert.equal(
    hintPrompt("trace-failed", { id: "a1", error: "Timed out.\nstack" }),
    "Why did trace a1 fail? The error is Timed out.",
  );
});
