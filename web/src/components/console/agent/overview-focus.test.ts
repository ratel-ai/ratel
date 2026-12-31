import assert from "node:assert/strict";
import { test } from "node:test";
import { focusSetup } from "./overview-focus";

/** A part of the document with these marks. */
function part(...marks: string[]) {
  const focused: string[] = [];
  const querySelector = (selector: string) => {
    const mark = marks.find((name) => selector.includes(name));
    return mark ? { focus: () => focused.push(mark) } : null;
  };
  return { focused, root: { querySelector } as unknown as ParentNode };
}

test("the focus goes to the card in front of this Overview, else to its heading", () => {
  // Next keeps the page of the project step in the document, hidden, with its setup card.
  const page = part("data-setup-card", "data-card-stack-heading");
  const was = Object.getOwnPropertyDescriptor(globalThis, "document");
  Object.defineProperty(globalThis, "document", { value: page.root, configurable: true });
  try {
    const next = part("data-setup-card", "data-card-stack-heading");
    focusSetup(next.root);
    assert.deepEqual(next.focused, ["data-setup-card"]);
    const last = part("data-card-stack-heading");
    focusSetup(last.root);
    assert.deepEqual(last.focused, ["data-card-stack-heading"]);
    assert.deepEqual(page.focused, []);
  } finally {
    if (was) Object.defineProperty(globalThis, "document", was);
    else Reflect.deleteProperty(globalThis, "document");
  }
});
