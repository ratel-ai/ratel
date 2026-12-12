import assert from "node:assert/strict";
import { test } from "node:test";
import { observeRetrieval } from "./evidence";

/** Nightly lane: cases of `evidence.test.ts` that `evidence.integration.test.ts` covers. */

// — retrieval observation ---------------------------------------------------

type FakeRow = { payload: unknown; topK: number | null };

/** The minimum drizzle chain `observeRetrieval` walks. */
function fakeDb(rows: FakeRow[]) {
  const chain = {
    from: () => chain,
    where: () => chain,
    orderBy: () => chain,
    limit: async () => rows,
  };
  return { select: () => chain } as never;
}

const WINDOW = { since: new Date("2026-09-01T00:00:00Z"), until: new Date("2026-09-14T00:00:00Z") };

test("stages are read from the payload the parser preserved", async () => {
  const observed = await observeRetrieval(
    "p",
    WINDOW,
    fakeDb([{ payload: { stages: ["bm25", "dense", "rrf"] }, topK: 5 }]),
  );
  assert.deepEqual(observed.stages, ["bm25", "dense", "rrf"]);
  assert.equal(observed.topK, 5);
  assert.equal(observed.samples, 1);
});

test("the most common configuration wins, not the most recent", async () => {
  const observed = await observeRetrieval(
    "p",
    WINDOW,
    fakeDb([
      { payload: { stages: ["bm25"] }, topK: null },
      { payload: { stages: ["bm25", "dense", "rrf"] }, topK: null },
      { payload: { stages: ["bm25", "dense", "rrf"] }, topK: null },
    ]),
  );
  assert.deepEqual(observed.stages, ["bm25", "dense", "rrf"]);
  assert.equal(observed.samples, 3);
});

test("no reported stages is an absence, never a guessed default", async () => {
  const observed = await observeRetrieval(
    "p",
    WINDOW,
    fakeDb([
      { payload: { took_ms: 4 }, topK: 5 },
      { payload: null, topK: null },
    ]),
  );
  assert.deepEqual(observed.stages, []);
  assert.equal(observed.samples, 0);
});
