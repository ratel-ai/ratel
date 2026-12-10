import assert from "node:assert/strict";
import { test } from "node:test";
import { interactiveRunDeps } from "./interactive";

const approvals = { expireRun: async () => 0 };

test("the interactive prompt speaks of the page only when the member sent one", () => {
  const withPage = interactiveRunDeps({}, approvals, { page: true }).systemPrompt?.("") ?? "";
  assert.match(withPage, /You see their page/);
  assert.match(withPage, /go_to_page/);
  // An ask through MCP: no browser, no page, and no page tool to name.
  const without = interactiveRunDeps({}, approvals, { page: false }).systemPrompt?.("") ?? "";
  assert.match(without, /waits for the member's approval/);
  assert.doesNotMatch(without, /You see their page|read_page|go_to_page/);
  assert.doesNotMatch(without, /console page/);
});

test("with proposals, the chat proposes the changes the member asks to see as cards", () => {
  const prompt =
    interactiveRunDeps({}, approvals, { page: false, proposals: true }).systemPrompt?.("") ?? "";
  assert.match(prompt, /make each one a card with propose_action/);
  assert.doesNotMatch(prompt, /Make no card/);
  assert.match(prompt, /waits for the member's approval/, "doing it now still asks first");
  const plain = interactiveRunDeps({}, approvals, { page: false }).systemPrompt?.("") ?? "";
  assert.match(plain, /Make no card/);
  assert.doesNotMatch(plain, /make each one a card/);
});
