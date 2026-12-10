import assert from "node:assert/strict";
import { test } from "node:test";
import { createAttributeMappingIngest, MAPPINGS_MS } from "./ingest";

/** The cache that ingest reads a project's mappings through. */

function setup() {
  const reads: string[] = [];
  const state = { now: 0, keys: ["order_ref"], fails: false };
  const ingest = createAttributeMappingIngest({
    load: async (projectId) => {
      reads.push(projectId);
      if (state.fails) throw new Error("away");
      return { session: state.keys };
    },
    now: () => state.now,
  });
  return { ...ingest, reads, state };
}

test("a project is read one time a minute, and a change applies in the next one", async () => {
  const { mappings, reads, state } = setup();
  await mappings("a");
  state.keys = ["case_ref"];
  state.now = MAPPINGS_MS - 1;
  assert.deepEqual(await mappings("a"), { session: ["order_ref"] });
  assert.deepEqual(reads, ["a"]);
  await mappings("b");
  state.now = MAPPINGS_MS;
  assert.deepEqual(await mappings("a"), { session: ["case_ref"] });
  assert.deepEqual(reads, ["a", "b", "a"]);
});

test("a failed read is not kept: the next export reads again", async () => {
  const { mappings, state } = setup();
  state.fails = true;
  await assert.rejects(mappings("a"));
  state.fails = false;
  assert.deepEqual(await mappings("a"), { session: ["order_ref"] });
});
