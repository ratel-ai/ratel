import assert from "node:assert/strict";
import { test } from "node:test";
import { cacheSeenModels } from "./seen-models-cache";
import type { SeenModel } from "./store";

/** The per-project cache of the seen models: Settings > General reads it on each load. */

const P = "project-1";

const ONE: SeenModel[] = [{ model: "gpt-4o", calls: 2, unpricedCalls: 1 }];
const TWO: SeenModel[] = [{ model: "gpt-4o", calls: 3, unpricedCalls: 0 }];

test("a read in the fresh time reuses the last result, and loads that run together share one read", async () => {
  let clock = 0;
  const { calls, lookup } = counter([ONE, TWO]);
  const seen = cacheSeenModels(lookup, { freshMs: 1000, now: () => clock });

  const [a, b] = await Promise.all([seen.get(P), seen.get(P)]);
  assert.deepEqual([a, b], [ONE, ONE]);
  clock = 999;
  assert.deepEqual(await seen.get(P), ONE);
  assert.deepEqual(calls, [P]);
  assert.deepEqual(await seen.get("project-2"), TWO);
});

test("after the fresh time, a read gets the old result at once and the next read gets the new one", async () => {
  let clock = 0;
  const { calls, lookup } = counter([ONE, TWO]);
  const seen = cacheSeenModels(lookup, { freshMs: 1000, now: () => clock });

  await seen.get(P);
  clock = 1000;
  assert.deepEqual(await seen.get(P), ONE);
  assert.deepEqual(await seen.get(P), TWO);
  assert.deepEqual(calls, [P, P]);
});

test("after an invalidate, the next read waits for a new result", async () => {
  const { calls, lookup } = counter([ONE, TWO]);
  const seen = cacheSeenModels(lookup, { freshMs: 1000, now: () => 0 });

  await seen.get(P);
  seen.invalidate(P);
  assert.deepEqual(await seen.get(P), TWO);
  assert.deepEqual(calls, [P, P]);
});

test("an invalidate during a read keeps that read's result out of the cache", async () => {
  let release: (rows: SeenModel[]) => void = () => undefined;
  const results = [
    new Promise<SeenModel[]>((resolve) => (release = resolve)),
    Promise.resolve(TWO),
  ];
  let next = 0;
  const seen = cacheSeenModels(() => results[next++], { freshMs: 1000, now: () => 0 });

  const pending = seen.get(P);
  seen.invalidate(P);
  release(ONE);
  assert.deepEqual(await pending, ONE);
  assert.deepEqual(await seen.get(P), TWO);
});

test("a failed read is not kept: the error reaches the caller and the next read tries again", async () => {
  let clock = 0;
  const { calls, lookup } = counter([new Error("down"), ONE, new Error("down again"), TWO]);
  const seen = cacheSeenModels(lookup, { freshMs: 1000, now: () => clock });

  await assert.rejects(seen.get(P), /down/);
  assert.deepEqual(await seen.get(P), ONE);
  // A failed refresh in the background keeps the old result.
  clock = 1000;
  assert.deepEqual(await seen.get(P), ONE);
  await flush();
  assert.deepEqual(await seen.get(P), ONE);
  await flush();
  assert.deepEqual(await seen.get(P), TWO);
  assert.equal(calls.length, 4);
});

function flush(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

test("the cache keeps at most maxEntries projects", async () => {
  const { calls, lookup } = counter([ONE]);
  const seen = cacheSeenModels(lookup, { freshMs: 1000, maxEntries: 2, now: () => 0 });

  await seen.get("a");
  await seen.get("b");
  await seen.get("c");
  await seen.get("a");
  assert.deepEqual(calls, ["a", "b", "c", "a"]);
});

function counter(results: (SeenModel[] | Error)[]) {
  const calls: string[] = [];
  let next = 0;
  const lookup = async (projectId: string): Promise<SeenModel[]> => {
    calls.push(projectId);
    const result = results[Math.min(next++, results.length - 1)];
    if (result instanceof Error) throw result;
    return result;
  };
  return { calls, lookup };
}
