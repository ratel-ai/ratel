import assert from "node:assert/strict";
import { test } from "node:test";
import { keepsPanelOpen } from "../src/components/peek";

/** A stand-in for an element: `closest` answers by the selectors the element would match. */
const at = (...matches: string[]) => ({
  closest: (selector: string) =>
    selector
      .split(",")
      .map((part) => part.trim())
      .some((part) => matches.includes(part))
      ? {}
      : null,
});

test("a click outside the Panel closes it on the page's own space, not on a row, a control or an overlay", () => {
  assert.equal(keepsPanelOpen(at()), false, "blank space or text closes it");
  assert.equal(keepsPanelOpen(at("tr")), true, "another row switches it");
  assert.equal(keepsPanelOpen(at("button")), true, "a control leaves it open");
  assert.equal(keepsPanelOpen(at("a")), true);
  assert.equal(keepsPanelOpen(at('[role="menu"]')), true, "a menu over the page");
  assert.equal(keepsPanelOpen(at('[role="tooltip"]')), true);
  assert.equal(
    keepsPanelOpen(at("[data-peek-keep]")),
    true,
    "a part of the page that asks to keep it",
  );
  assert.equal(keepsPanelOpen(null), true, "no target: nothing to decide on");
});
