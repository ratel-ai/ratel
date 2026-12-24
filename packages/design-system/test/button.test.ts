import assert from "node:assert/strict";
import { after, test } from "node:test";
import { JSDOM } from "jsdom";

// React and Base UI look for a DOM when they load, so it comes before their imports.
const dom = new JSDOM('<!doctype html><div id="root"></div>', { pretendToBeVisual: true });
const { window } = dom;
Object.assign(globalThis, {
  window,
  document: window.document,
  HTMLElement: window.HTMLElement,
  IS_REACT_ACT_ENVIRONMENT: true,
});
const { act, createElement } = await import("react");
const { createRoot } = await import("react-dom/client");
const { Button } = await import("../src/components/button");

after(() => window.close());

/** What page translation does: each text node gives its place to an element of the browser's own. */
function translatePage(root: Element, translated: string) {
  const texts = window.document.createTreeWalker(root, window.NodeFilter.SHOW_TEXT);
  const nodes: Node[] = [];
  while (texts.nextNode()) nodes.push(texts.currentNode);
  for (const node of nodes) {
    const outer = window.document.createElement("font");
    const inner = window.document.createElement("font");
    inner.textContent = translated;
    outer.append(inner);
    node.parentNode?.replaceChild(outer, node);
  }
}

test("a button whose label the browser translated can start and stop loading", async () => {
  const container = window.document.getElementById("root") as HTMLElement;
  const root = createRoot(container);
  const render = (loading: boolean, label = "Save") =>
    act(() => root.render(createElement(Button, { loading }, label)));

  await render(false);
  const button = container.querySelector("button") as HTMLButtonElement;
  button.focus();
  translatePage(container, "Salva");

  for (const pass of ["first", "second"]) {
    await render(true);
    assert.equal(button.isConnected, true, `${pass} press: the page is not torn down`);
    const [spinner, ...others] = button.querySelectorAll("svg");
    assert.ok(spinner && others.length === 0, `${pass} press: the spinner shows`);
    assert.ok(
      spinner.classList.contains("order-first"),
      "last in the DOM, it is drawn before the label",
    );
    assert.equal(button.textContent, "Salva", "the translation stays");
    assert.equal(window.document.activeElement, button, "the focus stays");
    await render(false);
    assert.equal(button.querySelectorAll("svg").length, 0, `${pass} press: the spinner goes`);
  }

  await render(true, "Saving");
  assert.equal(button.isConnected, true, "a new label does not tear down the page either");
  assert.equal(
    button.textContent,
    "Salva",
    "a known limit: the old translation stays, since React writes to the text node that is gone",
  );
  await act(() => root.unmount());
  assert.equal(container.childNodes.length, 0);
});
