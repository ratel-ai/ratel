import assert from "node:assert/strict";
import { test } from "node:test";
import { tracesKeyShown } from "./traces-key";

test("the Agent view with a connect code hides the key: the prompt's ratel connect saves it", () => {
  assert.equal(
    tracesKeyShown({ view: "agent", connect: { code: "RC-ABCD", minting: false } }),
    false,
  );
});

test("the Agent view without a code shows the key", () => {
  assert.equal(tracesKeyShown({ view: "agent", connect: { minting: false } }), true);
});

test("the Agent view hides the key while a code is being made, so it does not flash", () => {
  assert.equal(tracesKeyShown({ view: "agent", connect: { minting: true } }), false);
});

test("the Human view always shows the key", () => {
  assert.equal(
    tracesKeyShown({ view: "human", connect: { code: "RC-ABCD", minting: false } }),
    true,
  );
  assert.equal(tracesKeyShown({ view: "human", connect: { minting: false } }), true);
});
