import assert from "node:assert/strict";
import { test } from "node:test";
import { DISMISS_STORAGE_KEY, type DismissItem, dismissStore } from "./dismiss-storage";

const ADA = "user-ada";
const item = (cardId: string, userId = ADA): DismissItem => ({
  userId,
  projectId: "project-1",
  cardId,
  action: "skip",
});

/** The part of `Storage` the store uses, in memory. */
function memory(initial?: string) {
  const values = new Map<string, string>(
    initial === undefined ? [] : [[DISMISS_STORAGE_KEY, initial]],
  );
  return {
    values,
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => void values.set(key, value),
    removeItem: (key: string) => void values.delete(key),
  };
}

test("what one page saves, the next page of the same user loads", () => {
  const storage = memory();
  dismissStore(() => storage, ADA).save({ "card-1": item("card-1") });
  assert.deepEqual(dismissStore(() => storage, ADA).load(), { "card-1": item("card-1") });
});

test("an empty save leaves nothing in the storage", () => {
  const storage = memory();
  const store = dismissStore(() => storage, ADA);
  store.save({ "card-1": item("card-1") });
  store.save({});
  assert.equal(storage.values.size, 0);
});

test("another user's dismisses are never loaded, and are dropped", () => {
  const storage = memory(
    JSON.stringify({ "card-1": item("card-1", "user-bob"), "card-2": item("card-2") }),
  );
  assert.deepEqual(dismissStore(() => storage, ADA).load(), { "card-2": item("card-2") });
  assert.deepEqual(JSON.parse(storage.values.get(DISMISS_STORAGE_KEY) ?? "null"), {
    "card-2": item("card-2"),
  });
});

test("only another user's dismisses: the storage is emptied", () => {
  const storage = memory(JSON.stringify({ "card-1": item("card-1", "user-bob") }));
  assert.deepEqual(dismissStore(() => storage, ADA).load(), {});
  assert.equal(storage.values.size, 0);
});

test("anything that is not a dismiss is dropped", () => {
  for (const raw of [
    "not json",
    "null",
    "[1,2]",
    '"text"',
    JSON.stringify({ "card-1": null }),
    JSON.stringify({ "card-1": { ...item("card-1"), action: "accept" } }),
    JSON.stringify({ "card-1": { ...item("card-1"), projectId: 7 } }),
    // The key must be the item's own card.
    JSON.stringify({ "card-1": item("card-2") }),
    JSON.stringify({ "card-1": { userId: ADA, cardId: "card-1", action: "skip" } }),
  ]) {
    assert.deepEqual(dismissStore(() => memory(raw), ADA).load(), {}, raw);
  }
});

test("only the fields of a dismiss are loaded", () => {
  const storage = memory(JSON.stringify({ "card-1": { ...item("card-1"), feedback: "x" } }));
  assert.deepEqual(dismissStore(() => storage, ADA).load(), { "card-1": item("card-1") });
});

test("a browser that refuses its storage keeps nothing and does not throw", () => {
  const refused = () => {
    throw new Error("SecurityError");
  };
  const store = dismissStore(refused, ADA);
  store.save({ "card-1": item("card-1") });
  assert.deepEqual(store.load(), {});
});
