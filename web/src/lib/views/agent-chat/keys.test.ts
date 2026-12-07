import assert from "node:assert/strict";
import { test } from "node:test";
import { sendTarget } from "./keys";

test("with a here action, Enter works with the member and Cmd/Ctrl+Enter asks in the background", () => {
  assert.equal(sendTarget({ modifier: false, hasHere: true }), "here");
  assert.equal(sendTarget({ modifier: true, hasHere: true }), "background");
});

test("without a here action, every send is the one send", () => {
  assert.equal(sendTarget({ modifier: false, hasHere: false }), "background");
  assert.equal(sendTarget({ modifier: true, hasHere: false }), "background");
});
