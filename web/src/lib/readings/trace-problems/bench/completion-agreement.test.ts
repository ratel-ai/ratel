import assert from "node:assert/strict";
import { test } from "node:test";
import {
  type RunToolCall,
  runEndsOnHiddenError,
} from "@/lib/readings/trace-signals/signals/hidden-error";
import { detectHiddenErrors } from "../detect-result";
import { buildTimelines } from "../timeline";
import { buildBench } from "./cases";
import { BENCH_DOMAINS } from "./domains";

/**
 * Agent health and task completion read the same seeded calls the same way:
 * the bench's `hidden-error` windows fail exactly the sessions whose hidden
 * error is an issue occurrence, and the look-alike control (retried at once,
 * or failed openly) fails none, so its turns stay completed. Each bench
 * session is one run.
 */

const windows = buildBench();

function readBoth(id: string) {
  const window = windows.find((one) => one.id === id);
  assert.ok(window, id);
  const timelines = buildTimelines(window.rows);
  const issue = new Set(detectHiddenErrors(timelines).instances.map((one) => one.sessionId));
  const failed = new Set(
    timelines.flatMap((timeline) => {
      const calls: RunToolCall[] = [...timeline.calls]
        .sort((a, b) => a.at - b.at)
        .map((call) => ({
          toolId: call.toolId,
          traceId: call.traceId ?? null,
          at: call.at,
          ok: call.outcome === "ok",
          resultError: call.resultError ?? null,
        }));
      return runEndsOnHiddenError(calls) === null ? [] : [timeline.sessionId];
    }),
  );
  return { issue, failed };
}

test("hidden_error: Agent health and task completion name the same sessions on the bench", () => {
  for (const domain of BENCH_DOMAINS) {
    const { issue, failed } = readBoth(`${domain.id}/hidden-error`);
    assert.ok(failed.size > 0, domain.id);
    assert.deepEqual([...failed].sort(), [...issue].sort(), domain.id);
  }
});

test("hidden_error: the look-alike control fails no turn", () => {
  for (const domain of BENCH_DOMAINS) {
    const { issue, failed } = readBoth(`${domain.id}/hidden-error-alike`);
    assert.equal(issue.size, 0, domain.id);
    assert.equal(failed.size, 0, domain.id);
  }
});
