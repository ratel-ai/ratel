import assert from "node:assert/strict";
import { test } from "node:test";
import { WAITS } from "./waits";

/** The page, the summary, the stored issues and `get_session_issues` leave the same tools out. */

test("a tool that waits is one Agent health's slow-tool rule leaves out: by its name, or by the shape of its calls", () => {
  const check = WAITS.check!;
  assert.equal(check("wait_for_reply", []), true);
  assert.equal(check("AskUserQuestion", [900]), true);
  assert.equal(check("lookup_order", [200, 300, 250, 400]), false);
  // A typical call over 30 s with a tail ten times as long: someone answering.
  assert.equal(check("review_step", [...Array(19).fill(40_000), 900_000, 950_000]), true);
});
