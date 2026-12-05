import assert from "node:assert/strict";
import { test } from "node:test";
import {
  issueEffects,
  shortDuration,
  wasteEffects,
} from "@/components/console/session-issues/effects";

/**
 * What an issue causes, short for a table cell and in full words for its
 * title: the same facts either way.
 */

const waste = {
  share: 0.09,
  wastedCalls: 531,
  wastedMs: 88_000,
  wastedBytes: 0,
  failedCalls: 0,
  tokens: { input: 0, output: 11_100 },
};
const spaces = (parts: readonly string[]) => parts.join(" · ").replace(/\s/g, " ");

test("a waste in a cell is short, and in the title the same facts in full words", () => {
  assert.equal(spaces(wasteEffects(waste, false)), "≈ 11.1K tokens · +531 calls · 1m 28s wait");
  assert.equal(
    spaces(wasteEffects(waste, false, true)),
    "≈ 11.1K tokens · 531 extra calls · 1 min 28 s of waiting",
  );
  const failed = {
    ...waste,
    failedCalls: 57,
    wastedMs: 0,
    wastedBytes: 31_200_000,
    tokens: { input: 0, output: 0 },
  };
  assert.equal(spaces(wasteEffects(failed, true)), "57 failed · 31.2 MB resent");
  assert.equal(spaces(wasteEffects(failed, true, true)), "57 failed calls · 31.2 MB sent again");
});

test("an issue with no waste of its own says what it did, short and in full", () => {
  const row = (kind: "error_burst" | "retry_while_failing" | "guessed_tool", calls: number) => ({
    kind,
    calls,
    metrics: {},
    waste: null,
  });
  assert.deepEqual(issueEffects(row("error_burst", 16), true), ["16 failed at once"]);
  assert.deepEqual(issueEffects(row("error_burst", 16), true, true), ["16 failed calls at once"]);
  assert.deepEqual(issueEffects(row("retry_while_failing", 3), true), ["3 failed in a row"]);
  assert.deepEqual(issueEffects(row("guessed_tool", 100), true), ["100 calls, unknown name"]);
  assert.deepEqual(issueEffects(row("guessed_tool", 100), true, true), [
    "100 calls to a name that does not exist",
  ]);
});

test("a short duration: milliseconds, seconds, minutes with seconds under ten, hours with minutes", () => {
  assert.deepEqual(
    [450, 12_000, 88_000, 120_000, 2_078_000, 3_600_000, 3_900_000].map(shortDuration),
    ["450ms", "12s", "1m 28s", "2m", "34m", "1h", "1h 5m"],
  );
});
