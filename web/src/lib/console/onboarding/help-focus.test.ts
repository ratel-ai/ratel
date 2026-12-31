import assert from "node:assert/strict";
import { test } from "node:test";
import { takesFocus } from "./help-focus";

const calm = { open: true, wasOpen: true, undone: 0, answered: 0, isFree: true };

test("the card that shows takes the focus when the person opens or closes the help card", () => {
  assert.equal(takesFocus({ ...calm, wasOpen: false, isFree: false }), true);
  assert.equal(takesFocus({ ...calm, open: false, isFree: false }), true);
  assert.equal(takesFocus(calm), false);
});

test("a help card that an Undo brings back takes the focus one time", () => {
  assert.equal(takesFocus({ ...calm, undone: 1 }), true);
  assert.equal(takesFocus({ ...calm, undone: 1, answered: 1 }), false);
  assert.equal(takesFocus({ ...calm, open: false, wasOpen: false, undone: 1 }), false);
});

test("a person who comes back to it through the pile keeps the focus on the button of the pile", () => {
  // The card is drawn again, so it does not know that it answered the Undo.
  assert.equal(takesFocus({ ...calm, undone: 1, isFree: false }), false);
});
