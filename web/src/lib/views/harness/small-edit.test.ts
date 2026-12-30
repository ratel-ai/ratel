import assert from "node:assert/strict";
import { test } from "node:test";
import { tooLarge } from "./small-edit";

const words = (count: number, name = "w") =>
  Array.from({ length: count }, (_, at) => `${name}${at}`).join(" ");
const promptOf = (text: string, live: string) =>
  tooLarge({ kind: "prompt", text }, { text: live, playbook: null });
const lessons = (...texts: string[]) => ({
  items: texts.map((text, at) => ({ id: `ace-${at}`, text, helpful: 0, harmful: 0 })),
});

test("a few changed or added words are a small edit, and a rewrite is not", () => {
  const live = words(100);
  assert.equal(promptOf(`${live}\n${words(20, "new")}`, live), null);
  assert.equal(promptOf(live.replace("w10 w11", "x y z"), live), null);
  assert.equal(promptOf(words(80), live), null);
  assert.match(promptOf(words(79), live) ?? "", /keeps 79 of the 100 words/);
  assert.match(promptOf(words(100, "new"), live) ?? "", /keeps 0 of the 100 words/);
  // The same words in another order are another text.
  assert.ok(promptOf(live.split(" ").toReversed().join(" "), live));
});

test("a prompt can add 150 words, or 30% of a long one", () => {
  assert.equal(promptOf(`Be kind. ${words(150)}`, "Be kind."), null);
  assert.match(promptOf(`Be kind. ${words(151)}`, "Be kind.") ?? "", /adds 151 words/);
  const long = words(1_000, "live");
  assert.equal(promptOf(`${long} ${words(300)}`, long), null);
  assert.ok(promptOf(`${long} ${words(301)}`, long));
});

test("a playbook keeps each live lesson and adds at most nine", () => {
  const playbookOf = (texts: string[], live: string[]) =>
    tooLarge(
      { kind: "playbook", playbook: lessons(...texts) },
      { text: "", playbook: lessons(...live) },
    );
  const nine = words(9).split(" ");
  assert.equal(playbookOf(["a", "b", ...nine], ["a", "b"]), null);
  assert.match(playbookOf(["a", ...nine], ["a", "b"]) ?? "", /removes a live lesson/);
  assert.match(playbookOf(["a", "b", ...nine, "x"], ["a", "b"]) ?? "", /adds 10 lessons/);
});
