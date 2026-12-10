// First: lets node load the components' stylesheet imports, and gives the router contexts.

import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement } from "react";
import { type FailedCallItem, ToolFailures } from "@/components/console/agents/ToolFailures";
import { PROJECT_ID, render, visibleText } from "@/lib/views/tasks/test-support";
import { findDsViolations } from "../../../../eslint-rules/ds-tokens.mjs";

const NOW = "2026-12-09T12:00:00.000Z";
const href = (span: string) => `/project/${PROJECT_ID}/traces/abc?span=${span}`;
const CALLS: FailedCallItem[] = [
  {
    spanId: "s1",
    at: "2026-12-09T10:00:00.000Z",
    durationMs: 478,
    errorType: "validation",
    message: "section must be one of goal, context, acceptance",
    input: '{"key":"RAT-12","section":"summary"}',
    output: '{"isError":true}',
    href: href("s1"),
  },
  {
    spanId: "s2",
    at: "2026-12-08T10:00:00.000Z",
    durationMs: 1200,
    errorType: null,
    message: null,
    input: null,
    output: null,
    href: href("s2"),
  },
];

const panel = (errors: number) =>
  render(createElement(ToolFailures, { tool: "task_brief_edit", calls: CALLS, errors, now: NOW }));

test("a failed call says what went wrong, what the tool got and answered, and opens its step", () => {
  const html = panel(10);
  const text = visibleText(html);
  for (const words of [
    "The newest 2 of 10 failed calls",
    "validation",
    "Error: section must be one of goal, context, acceptance",
    "Input",
    "Output",
  ])
    assert.ok(text.includes(words), words);
  assert.ok(
    html.includes("  &quot;section&quot;: &quot;summary&quot;"),
    "the input JSON is indented",
  );
  const links = [...html.matchAll(/href="([^"]+)"/g)].map((match) => match[1]);
  assert.deepEqual(links, [href("s1"), href("s2")]);
  const violations = [...html.matchAll(/class="([^"]*)"/g)].flatMap((m) => findDsViolations(m[1]));
  assert.deepEqual(violations, []);
});

test("a call that captured no payload says so, and points at its trace step", () => {
  const text = visibleText(panel(2));
  assert.ok(text.includes("All 2 failed calls"));
  assert.ok(text.includes("This call recorded no input or output"));
  assert.ok(text.includes("error"), "no error.type reads as error");
});
