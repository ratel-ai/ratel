import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { type Step, Steps } from "../src/components/steps";

function render(steps: Step[], density?: "default" | "compact"): string {
  return renderToStaticMarkup(createElement(Steps, { steps, label: "Setup", density }));
}

test("a running step says so in a word and turns a spinner, a skipped one says skipped", () => {
  const html = render([
    { id: "a", title: "Detect", state: "running" },
    { id: "b", title: "Slack", state: "skipped" },
  ]);
  assert.match(html, /data-state="running"/);
  assert.match(html, />Running</);
  assert.match(html, /animate-spin/);
  assert.match(html, /data-state="skipped"/);
  assert.match(html, />Skipped</);
});

test("the selected step is the current one of the list, and only it", () => {
  const html = render(
    [
      { id: "a", title: "Name", state: "done" },
      { id: "b", title: "Traces", state: "current", selected: true },
    ],
    "compact",
  );
  assert.equal(html.split('aria-current="step"').length - 1, 1);
  assert.match(html, /aria-current="step"[^>]*class="[^"]*bg-hover/);
  assert.match(html, /class="flex flex-col"><p/, "compact: the state word under the title");
});

test("the default density keeps the roomy rows", () => {
  const html = render([{ id: "a", title: "Key", state: "todo" }]);
  assert.match(html, /pb-6/);
  assert.doesNotMatch(html, /aria-current/);
});
