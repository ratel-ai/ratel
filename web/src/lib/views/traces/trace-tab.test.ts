import assert from "node:assert/strict";
import { test } from "node:test";
import { initialTabOf } from "@/lib/views/traces/trace-view-props";

test("?tab=run is a tab only with a project profile; without one it reads as Timeline, as before", () => {
  assert.equal(initialTabOf("run", false), "timeline");
  assert.equal(initialTabOf("run", true), "run");
  assert.equal(initialTabOf("conversation", false), "conversation");
  assert.equal(initialTabOf("bogus", true), "timeline");
  assert.equal(initialTabOf(undefined, false), "timeline");
});
