import assert from "node:assert/strict";
import { test } from "node:test";
import { createAttributeMappingIngest, MAPPINGS_MS, RETRY_MS } from "./ingest";

/** The cache that ingest reads a project's mappings through. */

function setup() {
  const reads: string[] = [];
  const logs: unknown[] = [];
  const state = { now: 0, mappings: { session: ["order_ref"] } as object, fails: false };
  const ingest = createAttributeMappingIngest({
    load: async (projectId) => {
      reads.push(projectId);
      if (state.fails) throw new Error("away");
      return state.mappings;
    },
    now: () => state.now,
    logError: (message, _error, fields) => logs.push([message, fields]),
  });
  return { ...ingest, reads, logs, state };
}

test("a project is read one time a minute, and a change applies in the next one", async () => {
  const { mappings, reads, state } = setup();
  await mappings("a");
  state.mappings = { session: ["case_ref"] };
  state.now = MAPPINGS_MS - 1;
  assert.deepEqual(await mappings("a"), { session: ["order_ref"] });
  assert.deepEqual(reads, ["a"]);
  await mappings("b");
  state.now = MAPPINGS_MS;
  assert.deepEqual(await mappings("a"), { session: ["case_ref"] });
  assert.deepEqual(reads, ["a", "b", "a"]);
});

test("a failed read with no known mapping throws, and the next export reads again", async () => {
  const { mappings, logs, state } = setup();
  state.fails = true;
  await assert.rejects(mappings("a"), /away/);
  assert.deepEqual(logs, [], "ingest logs it");
  state.fails = false;
  assert.deepEqual(await mappings("a"), { session: ["order_ref"] });
});

test("a failed read keeps the last known mapping, and the log names no key", async () => {
  const { mappings, logs, state } = setup();
  await mappings("a");
  state.fails = true;
  state.now = MAPPINGS_MS;
  assert.deepEqual(await mappings("a"), { session: ["order_ref"] });
  assert.deepEqual(logs, [
    ["attribute mapping read failed: the last known mapping stays", { project_id: "a" }],
  ]);
  // Another project has no known mapping to keep.
  await assert.rejects(mappings("b"));
});

test("an outage is read one time per retry interval, not on each export", async () => {
  const { mappings, reads, state } = setup();
  await mappings("a");
  state.fails = true;
  state.now = MAPPINGS_MS;
  // Exports at the same time share one read.
  await Promise.all([mappings("a"), mappings("a"), mappings("a")]);
  state.now += RETRY_MS - 1;
  await mappings("a");
  assert.equal(reads.length, 2);
  state.now += 1;
  await mappings("a");
  assert.equal(reads.length, 3);
  assert.ok(RETRY_MS < MAPPINGS_MS);
});

test("after an outage the next good read counts: a removed mapping stops, for a full minute", async () => {
  const { mappings, reads, state } = setup();
  await mappings("a");
  state.fails = true;
  state.now = MAPPINGS_MS;
  await mappings("a");
  state.fails = false;
  state.mappings = {};
  state.now += RETRY_MS;
  assert.deepEqual(await mappings("a"), {});
  state.now += MAPPINGS_MS - 1;
  assert.deepEqual(await mappings("a"), {});
  assert.equal(reads.length, 3);
});
