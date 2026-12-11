import assert from "node:assert/strict";
import { test } from "node:test";
import { STEP_KIND_LABEL, stepKind, stepTitle } from "./step-kind";

const decision = { "ratel.decision.name": "book_relevance" };
const span = (
  attributes: Record<string, unknown>,
  spanClass = "other",
  operationName?: string,
) => ({
  name: "decide book_relevance",
  spanClass,
  operationName,
  attributes,
});

test("a span that names a decision is a Decision, titled with the decision", () => {
  const named = span({ ...decision, "gen_ai.agent.name": "library-desk" });
  assert.equal(stepKind(named), "decision");
  assert.equal(STEP_KIND_LABEL[stepKind(named)], "Decision");
  assert.equal(stepTitle(named), "book_relevance");
});

test("a model call, a tool call, a search and an agent that carry a decision keep their kind", () => {
  assert.equal(stepKind(span(decision, "llm_call")), "model");
  assert.equal(stepKind(span(decision, "tool")), "tool");
  assert.equal(stepKind(span(decision, "ratel_search")), "search");
  assert.equal(stepKind(span(decision, "other", "invoke_agent")), "agent");
});

test("a span with no decision name is the step it was", () => {
  assert.equal(stepKind(span({})), "step");
  assert.equal(stepKind(span({ "gen_ai.agent.name": "library-desk" })), "agent");
});
