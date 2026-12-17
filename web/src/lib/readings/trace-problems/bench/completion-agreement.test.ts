import assert from "node:assert/strict";
import { test } from "node:test";
import { actionClassOf } from "@/lib/readings/trace-signals/hallucinations/action-class";
import { claimWithoutCall } from "@/lib/readings/trace-signals/hallucinations/claims";
import {
  type RunModelCall,
  runEndedOnPendingTool,
} from "@/lib/readings/trace-signals/signals/cut-off";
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

/**
 * `tool_pending`: runs that ask for the write tool, run it,
 * ask for it again and stop (a step cap) are read; the clean control, the
 * same runs whose second call ran and that then answered, stays completed.
 */
function pendingWindow(stopped: boolean) {
  const runs: Array<{ calls: RunModelCall[]; toolStarts: number[] }> = [];
  for (let k = 0; k < 40; k += 1) {
    const at = k * 60_000;
    const model = (offset: number, finishReason: string): RunModelCall => ({
      at: at + offset,
      finishReason,
      outputTokens: 30,
      failed: false,
    });
    const calls = [model(0, k % 2 ? "tool_calls" : "tool-calls"), model(2_000, "tool_calls")];
    const toolStarts = [at + 1_000];
    if (!stopped) {
      toolStarts.push(at + 3_000);
      calls.push(model(4_000, "stop"));
    }
    runs.push({ calls, toolStarts });
  }
  return runs.filter((run) => runEndedOnPendingTool(run.calls, run.toolStarts)).length;
}

test("tool_pending: every stopped run is read, and the clean control stays completed", () => {
  assert.equal(pendingWindow(true), 40);
  assert.equal(pendingWindow(false), 0);
});

/**
 * `claimed_without_action` on each domain: the reply claims the write tool's
 * kind of action ("I've updated the ticket.") after the agent only listed and
 * read; the clean control, the same reply after the write call worked, stays
 * completed. A bare "Done." is never read.
 */
const CLAIM_OF = {
  create: "I've created it for you.",
  change: "I've updated it for you.",
  remove: "Deleted it for you.",
  read: null,
} as const;

test("claimed_without_action: a claim with no call of its kind is read on every domain, and the clean control stays completed", () => {
  for (const domain of BENCH_DOMAINS) {
    const { list, read, write } = domain.tools;
    const actionClass = actionClassOf(write);
    assert.ok(actionClass && actionClass !== "read", domain.id);
    const reply = CLAIM_OF[actionClass];
    assert.equal(claimWithoutCall(reply, [list, read]), actionClass, domain.id);
    assert.equal(claimWithoutCall(reply, [list, read, write]), null, domain.id);
    assert.equal(claimWithoutCall("Done.", [list, read]), null, domain.id);
  }
});
