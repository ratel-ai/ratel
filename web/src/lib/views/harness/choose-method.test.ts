import assert from "node:assert/strict";
import { test } from "node:test";
import { chooseMethod } from "./choose-method";

const PROMPT = "You are the support agent of a shop.";
const times = (count: number, text: (at: number) => string | null) =>
  Array.from({ length: count }, (_, at) => text(at));

test("a Catalog prompt gives GEPA, also when the project's own agent runs the cases", () => {
  for (const systems of [null, times(3, (at) => `Another prompt, number ${at}.`)]) {
    const choice = chooseMethod("support", systems);
    assert.deepEqual([choice.method, choice.baseText], ["gepa", undefined]);
    assert.match(choice.why, /^GEPA ran.*Catalog has the prompt support/);
  }
});

test("a prompt that 80% of the cases share gives GEPA, with the text around it left out", () => {
  const systems = [
    ...times(2, () => PROMPT),
    ...times(6, (at) => `${PROMPT}\nToday is day ${at}.`),
    ...times(2, (at) => `A second agent, number ${at}.`),
  ];
  const choice = chooseMethod(null, systems);
  assert.deepEqual([choice.method, choice.baseText], ["gepa", PROMPT]);
  assert.match(choice.why, /8 of 10 cases/);
  // One case more without it, and it is under 80%.
  assert.equal(chooseMethod(null, [...systems, null]).method, "ace");
});

test("the longest shared text wins, so the candidate replaces as much as it can", () => {
  const long = `${PROMPT} Be kind.`;
  const choice = chooseMethod(null, [PROMPT, ...times(9, () => long)]);
  assert.equal(choice.baseText, long);
});

test("no prompt, no shared prompt, or only a text that is too short gives ACE", () => {
  for (const systems of [
    times(5, () => null),
    times(5, () => " "),
    times(5, (at) => `The prompt of the user ${at}, who is new.`),
    times(5, () => "Be brief."),
  ]) {
    const choice = chooseMethod(null, systems);
    assert.deepEqual([choice.method, choice.baseText], ["ace", undefined]);
    assert.match(choice.why, /^ACE ran/);
  }
  assert.equal(
    chooseMethod(
      "support",
      times(5, () => null),
    ).method,
    "ace",
  );
});
