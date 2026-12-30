import assert from "node:assert/strict";
import { test } from "node:test";
import { playbookCopy, promptCopy } from "./copied";
import { playbookSection } from "./playbook";

const BEFORE =
  "You are the support agent of a shop. Answer in short sentences. Be polite to each customer. Never promise a refund that the rules do not allow. When you do not know the answer, say so and offer a person.";
const TEXT = `${BEFORE} Look up the order before you answer a question about it. Give the date of the delivery.`;
const match = (system: string) => promptCopy(system, { text: TEXT, before: BEFORE })?.match ?? null;

test("a copied prompt is found as it is, also with text around it and with filled-in names", () => {
  assert.equal(match(TEXT), "exact");
  assert.equal(match(`Today is Monday.\n\n${TEXT}\n\nThe customer is Ana.`), "exact");
  const named = { text: `Hello {{name}}. ${TEXT}`, before: `Hello {{name}}. ${BEFORE}` };
  assert.equal(promptCopy(`Hello Ana. ${TEXT}`, named)?.match, "exact");
});

test("a small edit of a copy is a close match, with the text that is live", () => {
  const edited = TEXT.replace("Be polite to each customer.", "Be kind to each customer.");
  const found = promptCopy(edited, { text: TEXT, before: BEFORE });
  assert.deepEqual(found, { match: "close", text: edited });
  assert.equal(
    match(TEXT.replace("Give the date of the delivery.", "Give the delivery date.")),
    "close",
  );
});

test("the text from before, and another prompt, are no copy", () => {
  assert.equal(match(BEFORE), null);
  assert.equal(match(BEFORE.replace("polite", "kind")), null, "an edit of the old text");
  assert.equal(match("You are a coding agent. Write tests first."), null);
  assert.equal(match(""), null);
});

test("a prompt that got shorter is found, and the longer one from before is not it", () => {
  const swap = { text: BEFORE, before: TEXT };
  assert.equal(promptCopy(BEFORE, swap)?.match, "exact");
  assert.equal(promptCopy(TEXT, swap), null);
});

const item = (text: string) => ({ id: text, text, helpful: 1, harmful: 0 });
const OLD = { items: [item("Say the date of the delivery in each answer about an order.")] };
const NEW = {
  items: [
    ...OLD.items,
    item("Read the refund rules before you say yes or no to a refund."),
    item("Ask for the order number when the customer gives none."),
  ],
};
const lessons = (system: string) =>
  playbookCopy(system, { playbook: NEW, before: OLD })?.match ?? null;

test("a copied playbook is found by its section, or by its new lessons with small edits", () => {
  assert.equal(lessons(`${BEFORE}\n\n${playbookSection(NEW)}`), "exact");
  const own = NEW.items.map(({ text }) => `* ${text}`).join("\n");
  assert.equal(lessons(`${BEFORE}\n\nRules:\n${own}`), "close", "in the words of the project");
  assert.equal(lessons(`${BEFORE}\n${own.replace("yes or no", "yes")}`), "close");
  assert.equal(
    lessons(`${BEFORE}\n\n${playbookSection(OLD)}`),
    null,
    "only the lesson from before",
  );
  assert.equal(lessons(`${BEFORE} ${NEW.items[1]?.text}`), null, "one of two new lessons");
  assert.equal(lessons(BEFORE), null);
});
