import assert from "node:assert/strict";
import { test } from "node:test";
import { withCandidate } from "./recorded-prompt";

const BASE = "You are the agent of {{company}}. Be {{tone}}.";

test("the candidate takes the place of the Catalog text, with the values and the text around it", () => {
  assert.deepEqual(
    withCandidate(
      "Rules.\nYou are the agent of Acme $& Co. Be kind.\nToday is Monday.",
      BASE,
      "Be {{tone}} for {{company}}.",
    ),
    { text: "Rules.\nBe kind for Acme $& Co.\nToday is Monday.", whole: false },
  );
});

test("a variable at the end takes the rest of the recorded prompt", () => {
  assert.deepEqual(withCandidate("Help Ada Lovelace", "Help {{name}}", "Assist {{name}} now"), {
    text: "Assist Ada Lovelace now",
    whole: false,
  });
});

test("a recorded prompt that does not have the Catalog text is replaced whole", () => {
  const cases: Array<[recorded: string, base: string]> = [
    ["Another prompt.", BASE],
    ["", BASE],
    ["a b", "{{x}}{{y}}"],
    ["You are Ada, not Bob.", "You are {{name}}, not {{name}}."],
  ];
  for (const [recorded, base] of cases) {
    assert.deepEqual(withCandidate(recorded, base, "New."), { text: "New.", whole: true }, base);
  }
});
