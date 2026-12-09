import assert from "node:assert/strict";
import { test } from "node:test";
import { cardPrompt, cardShortId, isCardShortId } from "./prompt";

const PROJECT = "11111111-1111-4111-8111-111111111111";
const CARD = "3A3b3c3d-3333-4333-8333-333333333333";

test("the short id of a card is the first 8 characters of its id, in lower case", () => {
  assert.equal(cardShortId(CARD), "3a3b3c3d");
});

test("the prompt is one line that names the card by its short id and its project", () => {
  const prompt = cardPrompt({ id: CARD, projectId: PROJECT });
  assert.equal(
    prompt,
    `Investigate Ratel card 3a3b3c3d in project ${PROJECT}. Tell me why it happened and draft a fix.`,
  );
  assert.doesNotMatch(prompt, /\n/);
  assert.ok(prompt.length <= 125, `${prompt.length} characters`);
});

test("only 8 hex characters are a short id", () => {
  assert.equal(isCardShortId("3a3b3c3d"), true);
  assert.equal(isCardShortId("3A3B3C3D"), true);
  for (const raw of ["3a3b3c3", "3a3b3c3d3", "3a3b3c3g", CARD, "", "3a3b-c3d"])
    assert.equal(isCardShortId(raw), false, raw);
});
