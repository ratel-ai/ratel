import assert from "node:assert/strict";
import { test } from "node:test";
import { actionClassOf } from "@/lib/readings/trace-signals/hallucinations/action-class";
import { readEndings } from "@/lib/readings/trace-signals/outcomes/endings";
import { claimWithoutCall } from "@/lib/readings/trace-signals/outcomes/endings/claimed-without-action";
import {
  type RunModelCall,
  runEndedOnPendingTool,
} from "@/lib/readings/trace-signals/signals/cut-off";
import {
  type RunToolCall,
  runEndsOnHiddenError,
} from "@/lib/readings/trace-signals/signals/hidden-error";
import { analyzeProblems } from "../analyze";
import { detectHiddenErrors } from "../detect-result";
import { detectTimeLimitCut } from "../detect-run";
import { detectCallCircles, detectRepeatedCalls } from "../detect-session";
import { DEFAULT_PROBLEM_THRESHOLDS } from "../thresholds";
import { buildTimelines } from "../timeline";
import { type BenchWindow, buildBench } from "./cases";
import { readerInputs } from "./completion-inputs";
import { BENCH_DOMAINS } from "./domains";
import { benchOptions } from "./score";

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

// ----- runs that end on their shape: looped_out, time_limit_cut, empty_answer -----

/** The sessions every ending reader fails, by cause. */
async function failedBy(window: BenchWindow) {
  const { turns, context } = readerInputs(window);
  const read = await readEndings(turns, context);
  const out = new Map<string, Set<string>>();
  for (const [turnId, cause] of read.byTurn) {
    const set = out.get(cause) ?? new Set<string>();
    set.add(turnId);
    out.set(cause, set);
  }
  return out;
}

const benchWindow = (id: string): BenchWindow => {
  const window = windows.find((one) => one.id === id);
  assert.ok(window, id);
  return window;
};

const sorted = (set: Iterable<string> | undefined) => [...(set ?? [])].sort();

test("looped_out: task completion fails exactly the loops Agent health names that a step cap ended inside, on every domain", async () => {
  for (const domain of BENCH_DOMAINS) {
    const window = benchWindow(`${domain.id}/sessions`);
    const timelines = buildTimelines(window.rows);
    const named = new Set(
      timelines.flatMap((timeline) =>
        [...detectRepeatedCalls(timeline), ...detectCallCircles(timeline)].map(
          (one) => one.sessionId,
        ),
      ),
    );
    const capped = window.sessions
      .filter((truth) => truth.sessionId.includes("-capped-"))
      .map((truth) => truth.sessionId);
    assert.equal(capped.length, 6, domain.id);
    for (const sessionId of capped) assert.ok(named.has(sessionId), `${domain.id} ${sessionId}`);
    const failed = await failedBy(window);
    assert.deepEqual(sorted(failed.get("looped_out")), capped.sort(), domain.id);
  }
});

test("looped_out: a loop left for a call that worked, a loop that answered, and the look-alikes fail no turn", async () => {
  for (const domain of BENCH_DOMAINS) {
    const window = benchWindow(`${domain.id}/sessions`);
    const looped = (await failedBy(window)).get("looped_out") ?? new Set();
    const controls = window.sessions.filter(
      (truth) =>
        truth.sessionId.includes("-repeated_call-left-") ||
        (truth.kind !== null &&
          ["repeated_call", "call_circle"].includes(truth.kind) &&
          !truth.sessionId.includes("-capped-")) ||
        truth.lookAlikeOf === "repeated_call" ||
        truth.lookAlikeOf === "call_circle" ||
        (truth.kind === null && truth.lookAlikeOf === null),
    );
    assert.ok(controls.length > 20, domain.id);
    for (const truth of controls)
      assert.ok(!looped.has(truth.sessionId), `${domain.id} ${truth.sessionId}`);
  }
});

test("time_limit_cut: Agent health and task completion name the same cut runs on every domain", async () => {
  for (const domain of BENCH_DOMAINS) {
    const window = benchWindow(`${domain.id}/time-limit`);
    const issue = detectTimeLimitCut(window.runs!, buildTimelines(window.rows)).instances.map(
      (one) => one.sessionId,
    );
    assert.equal(issue.length, 20, domain.id);
    const failed = await failedBy(window);
    assert.deepEqual(sorted(failed.get("time_limit_cut")), issue.sort(), domain.id);
  }
});

test("time_limit_cut: long runs that sat idle or answered fail no turn", async () => {
  for (const domain of BENCH_DOMAINS) {
    for (const id of ["time-limit-idle", "time-limit-answered"]) {
      const window = benchWindow(`${domain.id}/${id}`);
      assert.equal(
        detectTimeLimitCut(window.runs!, buildTimelines(window.rows)).instances.length,
        0,
        `${domain.id}/${id}`,
      );
      const failed = await failedBy(window);
      assert.equal(failed.get("time_limit_cut")?.size ?? 0, 0, `${domain.id}/${id}`);
    }
  }
});

const ENDING_KINDS = ["run_no_answer", "tool_pending", "empty_answer", "answer_truncated"] as const;

/** The sessions each issue of how a run ended lists, as the page reads the window (each bench session is one run). */
function listedBy(window: BenchWindow) {
  const analysis = analyzeProblems(window.rows, benchOptions(window, DEFAULT_PROBLEM_THRESHOLDS));
  return new Map(
    ENDING_KINDS.map((kind) => [
      kind,
      analysis.sessions.filter((one) => one.kinds.includes(kind)).map((one) => one.sessionId),
    ]),
  );
}

test("tool_pending and empty_answer: the issue and the task cause name the same runs on every domain", async () => {
  for (const domain of BENCH_DOMAINS) {
    for (const [id, cause] of [
      ["empty-answer", "empty_answer"],
      ["tool-pending", "tool_pending"],
    ] as const) {
      const window = benchWindow(`${domain.id}/${id}`);
      const failed = await failedBy(window);
      const listed = listedBy(window);
      assert.equal(failed.get(cause)?.size, 12, `${domain.id}/${id}`);
      assert.deepEqual([...failed.keys()], [cause], `${domain.id}/${id}`);
      assert.deepEqual(sorted(listed.get(cause)), sorted(failed.get(cause)), `${domain.id}/${id}`);
      // One run, one ending: a run cut at its limit before it stopped is told once.
      for (const other of ENDING_KINDS)
        if (other !== cause) assert.deepEqual(listed.get(other), [], `${domain.id}/${id} ${other}`);
    }
  }
});

test("tool_pending and empty_answer: every other window of the bench names the same runs, and no clean control gets one", async () => {
  for (const window of windows.filter((one) => one.runs)) {
    if (/\/(empty-answer|tool-pending)$/.test(window.id)) continue;
    const read = { ...window, coverage: true };
    const listed = listedBy(read);
    const failed = await failedBy(read);
    for (const cause of ["tool_pending", "empty_answer"] as const) {
      assert.deepEqual(listed.get(cause), [], window.id);
      assert.equal(failed.get(cause)?.size ?? 0, 0, window.id);
    }
  }
});
