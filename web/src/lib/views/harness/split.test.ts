import assert from "node:assert/strict";
import { test } from "node:test";
import { MIN_CASES, splitCases } from "./split";

type Case = { id: string; sessionId: string; endedAt: Date };

/** `turns` cases for each session, the sessions one after another. */
function cases(sessions: number, turns: number): Case[] {
  return Array.from({ length: sessions * turns }, (_, index) => ({
    id: `c${index}`,
    sessionId: `s${Math.floor(index / turns)}`,
    endedAt: new Date(index * 60_000),
  }));
}

function sets(input: readonly Case[], seed = "seed") {
  const result = splitCases(input, seed);
  assert.ok(result.ok, JSON.stringify(result));
  return result.sets;
}

const ids = (list: readonly Case[]) => list.map(({ id }) => id);

test("a session is in one set, and each case is in a set", () => {
  // Two sessions that go on at the same time: their turns alternate.
  const input = cases(20, 3).map((one, index) => ({ ...one, sessionId: `s${index % 20}` }));
  const { train, validation, test: held } = sets(input);
  const where = [train, validation, held].map((set) => new Set(set.map((c) => c.sessionId)));
  assert.equal(
    where.reduce((sum, { size }) => sum + size, 0),
    20,
  );
  assert.equal(train.length + validation.length + held.length, input.length);
});

test("the test set is the newest sessions", () => {
  const { train, validation, test: held } = sets(cases(20, 3));
  const newest = Math.max(...[...train, ...validation].map((one) => one.endedAt.getTime()));
  assert.ok(held.every((one) => one.endedAt.getTime() > newest));
  assert.equal(held.length, 36);
});

test("the same cases and seed give the same split in any order, and another seed another one", () => {
  const input = cases(30, 2);
  const first = sets(input);
  const again = sets(input.toReversed());
  assert.deepEqual(again, first);
  const other = sets(input, "other");
  assert.deepEqual(ids(other.test), ids(first.test), "the seed does not move the newest");
  assert.notDeepEqual(ids(other.validation), ids(first.validation));
});

test("too few cases, or one session with most of them, is refused with the reason", () => {
  const enough = MIN_CASES.train + MIN_CASES.validation + MIN_CASES.test;
  assert.ok(splitCases(cases(enough, 1), "seed").ok);
  const few = splitCases(cases(enough - 1, 1), "seed");
  assert.ok(!few.ok);
  assert.equal(few.code, "too_few_cases");
  assert.match(
    few.message,
    /has 27 unread cases in 27 sessions, and 27 of them can test.*at least 5 cases to train/,
  );
  assert.ok(!splitCases(cases(2, 30), "seed").ok);
  assert.ok(!splitCases([], "seed").ok);
});
