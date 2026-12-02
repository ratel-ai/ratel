import assert from "node:assert/strict";
import { test } from "node:test";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import { type ComponentType, createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { AsksPack, IntentFlow, IntentMap, ToolNetwork } from "@/components/console/intent-map/lazy";
import { renderLoaded } from "@/lib/views/intents/map/render-loaded";
import { DEMO_ROWS, mapModelFrom } from "@/lib/views/intents/map/tool-network-fixture";

const model = mapModelFrom(DEMO_ROWS);
const noop = () => {};
const LENSES: ReadonlyArray<[string, ComponentType<never>, Record<string, unknown>]> = [
  [
    "map",
    IntentMap as ComponentType<never>,
    { model, selectedId: null, onOpen: noop, onClear: noop },
  ],
  [
    "asks",
    AsksPack as ComponentType<never>,
    {
      model,
      read: { status: "ready", trees: new Map() },
      focus: null,
      onFocus: noop,
      onOpenIntent: noop,
    },
  ],
  [
    "tools",
    ToolNetwork as ComponentType<never>,
    { model, steps: [], selectedId: null, onOpen: noop, onClear: noop },
  ],
  ["flow", IntentFlow as ComponentType<never>, { model, selectedId: null, onOpen: noop }],
];

function inApp(lens: ComponentType<never>, props: Record<string, unknown>) {
  return createElement(
    AppRouterContext.Provider,
    { value: { push() {} } as never },
    createElement(lens, props as never),
  );
}

/** The classes that size a box: its height, its least height, its width and its border. */
function sizing(html: string, index: number): string[] {
  const boxes = [...html.matchAll(/<div[^>]*?class="([^"]*)"/g)].map(([, classes]) => classes);
  return boxes[index]
    .split(" ")
    .filter((name) => /^(min-)?h-|^w-|^border$|^rounded-lg$/.test(name))
    .sort();
}

test("while a lens's code loads, its place has the box the drawing has, so nothing moves", async () => {
  // Before any chunk loads: each lens is its placeholder.
  const placeholders = LENSES.map(([name, lens, props]) => {
    const html = renderToStaticMarkup(inApp(lens, props));
    assert.match(html, /Drawing the|dot-grid|h-\[348px\]/, `${name} shows its placeholder`);
    return html;
  });
  const drawings = [];
  for (const [, lens, props] of LENSES) drawings.push(await renderLoaded(inApp(lens, props)));

  for (const [i, [name]] of LENSES.entries()) {
    assert.notEqual(drawings[i], placeholders[i], `${name} loads its drawing`);
    // The flow's box is the one inside its frame, where it lays out.
    const depth = name === "flow" ? 1 : 0;
    const box = sizing(placeholders[i], depth);
    assert.ok(box.length > 0, `${name}'s placeholder has a size`);
    assert.deepEqual(box, sizing(drawings[i], depth), `${name}'s placeholder is its box`);
  }
});
