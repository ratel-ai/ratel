import assert from "node:assert/strict";
import { test } from "node:test";
import { MAX_NAME_CHARS } from "./config";
import {
  parseScorerWords,
  SCORER_WORDS_MAX,
  scorerWordsProblem,
  scorerWordsRequest,
} from "./words";

const answer = (fields: Record<string, unknown>) =>
  JSON.stringify({
    name: "Confirms before refunds",
    criteria: "The agent confirms the order number before it refunds anything.",
    ...fields,
  });

test("an answer becomes a scorer's name and the criteria a model checks each run against", () => {
  const parsed = parseScorerWords(answer({}));
  assert.ok(parsed.ok);
  assert.equal(parsed.draft.name, "Confirms before refunds");
  assert.match(parsed.draft.criteria, /order number/);
});

test("an answer with no criteria is no scorer; one with no name is named from its criteria", () => {
  assert.equal(parseScorerWords("no json").ok, false);
  assert.equal(parseScorerWords(answer({ criteria: "  " })).ok, false);
  assert.equal(parseScorerWords(answer({ criteria: 4 })).ok, false);
  const nameless = parseScorerWords(answer({ name: "" }));
  assert.ok(nameless.ok);
  assert.ok(nameless.draft.name.length > 0);
  assert.ok(nameless.draft.name.length <= MAX_NAME_CHARS);
});

test("the words are checked before any model call; the request holds only them", () => {
  assert.match(scorerWordsProblem(" ") ?? "", /Say/);
  assert.match(scorerWordsProblem("x".repeat(SCORER_WORDS_MAX + 1)) ?? "", /at most/);
  assert.equal(scorerWordsProblem("A support agent for an online shop"), null);
  const request = scorerWordsRequest("A support agent for an online shop");
  assert.equal(request.user, "A support agent for an online shop");
  assert.match(request.system, /criteria/);
});
