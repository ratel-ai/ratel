import assert from "node:assert/strict";
import { test } from "node:test";
import { ledgerRegistration } from "./register";

test("the ledger registers the build job, the source backfill and their before-steps", () => {
  assert.deepEqual(Object.keys(ledgerRegistration.jobs ?? {}), [
    "build_trace_turns",
    "backfill_turn_sources",
  ]);
  assert.deepEqual(
    (ledgerRegistration.drainSteps ?? []).map((s) => [s.name, s.phase, s.retentionOnly ?? false]),
    [
      ["trace_turns_build_enqueue", "before", false],
      ["turn_sources_backfill_enqueue", "before", false],
    ],
  );
});
