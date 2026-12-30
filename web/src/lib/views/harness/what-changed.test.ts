import assert from "node:assert/strict";
import { test } from "node:test";
import { lessonChanges, promptChanges } from "./what-changed";

test("a prompt in one line still shows each new and each removed sentence", () => {
  const { summary, items, more } = promptChanges(
    "You help customers. Be short. Guess the date.",
    "You help customers. Be short.\n\n## Rules\n- Look up the order first. Say the date.",
  );
  assert.equal(summary, "3 new sentences, 1 sentence taken out, 2 sentences kept.");
  assert.deepEqual(items, [
    { type: "add", text: "Rules" },
    { type: "add", text: "Look up the order first." },
    { type: "add", text: "Say the date." },
    { type: "del", text: "Guess the date." },
  ]);
  assert.equal(more, 0);
});

test("a long list is cut, keeps a place for what was removed, and says how many it leaves out", () => {
  const lines = (name: string, count: number) =>
    Array.from({ length: count }, (_, at) => `${name} ${at}.`);
  const { items, more } = lessonChanges(lines("Old", 5), lines("New", 9));
  assert.deepEqual(
    items.map(({ type }) => type),
    ["add", "add", "add", "add", "del", "del"],
  );
  assert.equal(more, 8);
  assert.match(promptChanges("- Be kind.", "Be kind.").summary, /Only the layout/);
});
