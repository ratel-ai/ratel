import assert from "node:assert/strict";
import { test } from "node:test";
import { FIRST_PLACES, MAX_PLACES, placesFor, type RunUsage } from "./places";

/** A run of 6 s in a VM of 4 GB and 2 CPUs. */
const run = (memoryMb: number, cpuMs: number): RunUsage => ({
  memoryPeakBytes: memoryMb * 1024 ** 2,
  cpuMs,
  wallMs: 6_000,
  vmMemoryBytes: 4 * 1024 ** 3,
  vmCpus: 2,
});

test("the places are the runs that fill half of the memory or half of the CPUs, whichever comes first", () => {
  assert.equal(placesFor(run(60, 100)), MAX_PLACES);
  assert.equal(placesFor(run(200, 100)), 10);
  assert.equal(placesFor(run(60, 600)), 10);
});

test("a heavy run, and a run with no reading, leave the first places", () => {
  assert.equal(placesFor(run(900, 100)), FIRST_PLACES);
  assert.equal(placesFor(run(60, 6_000)), FIRST_PLACES);
  assert.equal(placesFor(null), FIRST_PLACES);
});
