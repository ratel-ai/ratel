import assert from "node:assert/strict";
import { test } from "node:test";
import { fixKey } from "./key";

test("the key of a fix is stable for the same evals and draft, in any order", () => {
  const a = fixKey({ fixId: "craft:1", evalIds: ["r1", "r2"], draftId: "d1" });
  assert.equal(a, fixKey({ fixId: "craft:1", evalIds: ["r2", "r1"], draftId: "d1" }));
  assert.match(a, /^[0-9a-f]{32}$/);
});

test("a new eval run, a new draft or another fix gives another key", () => {
  const a = fixKey({ fixId: "craft:1", evalIds: ["r1"], draftId: null });
  assert.notEqual(a, fixKey({ fixId: "craft:1", evalIds: ["r9"], draftId: null }));
  assert.notEqual(a, fixKey({ fixId: "craft:1", evalIds: ["r1"], draftId: "d2" }));
  assert.notEqual(a, fixKey({ fixId: "craft:2", evalIds: ["r1"], draftId: null }));
});

test("a prompt edit's version key is part of the key; a fix without one keeps its old key", () => {
  const plain = fixKey({ fixId: "craft:1", evalIds: ["r1"], draftId: null });
  assert.equal(
    plain,
    fixKey({ fixId: "craft:1", evalIds: ["r1"], draftId: null, versionKey: null }),
  );
  const v1 = fixKey({
    fixId: "prompt:1",
    evalIds: [],
    draftId: null,
    versionKey: "base1-cand1-live1",
  });
  assert.notEqual(
    v1,
    fixKey({ fixId: "prompt:1", evalIds: [], draftId: null, versionKey: "base1-cand1-live2" }),
  );
  assert.notEqual(v1, fixKey({ fixId: "prompt:1", evalIds: [], draftId: null }));
});
