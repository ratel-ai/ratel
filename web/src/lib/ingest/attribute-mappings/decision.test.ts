import assert from "node:assert/strict";
import { test } from "node:test";
import { parseDecisionMapping } from "./decision";

const error = (raw: Parameters<typeof parseDecisionMapping>[0]) => {
  const result = parseDecisionMapping(raw);
  assert.ok(!result.ok);
  return result.error;
};

test("a mapping has a name, the key of each field it names, and the tool it follows", () => {
  assert.deepEqual(
    parseDecisionMapping({
      name: " Book relevance ",
      fields: { input: " branch.sift.seen ", removed: "branch.sift.out" },
      afterTool: " search_books ",
    }),
    {
      ok: true,
      mapping: {
        name: "Book relevance",
        fields: { input: "branch.sift.seen", removed: "branch.sift.out" },
        afterTool: "search_books",
      },
    },
  );
});

test("one count or one way to end is enough; a cut-off or a duration alone is not", () => {
  assert.ok(parseDecisionMapping({ name: "d", fields: { skipped: "branch.skipped" } }).ok);
  assert.match(error({ name: "d", fields: {} }), /at least one/);
  assert.match(
    error({ name: "d", fields: { threshold: "branch.cut", duration_ms: "branch.ms" } }),
    /at least one of input, kept, removed, unsure, skipped, timeout, error/,
  );
});

test("the keys a session mapping refuses are refused here too, and so is a key used twice", () => {
  for (const key of [
    "gen_ai.usage.input_tokens",
    "ratel.decision.input_count",
    "api_key",
    "a b",
    "",
  ])
    assert.ok(error({ name: "d", fields: { input: key } }), key);
  assert.match(error({ name: "d", fields: { input: "branch.n", kept: "branch.n" } }), /two times/);
});

test("a name is needed, short, and one line", () => {
  for (const name of ["", "  ", "x".repeat(61), "a\nb"])
    assert.ok(error({ name, fields: { input: "branch.n" } }));
});
