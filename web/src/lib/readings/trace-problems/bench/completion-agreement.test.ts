import assert from "node:assert/strict";
import { test } from "node:test";
import { actionClassOf } from "@/lib/readings/trace-signals/hallucinations/action-class";
import { claimWithoutCall } from "@/lib/readings/trace-signals/hallucinations/claims";
import { readEndings } from "@/lib/readings/trace-signals/outcomes/endings";
import type {
  EndingContext,
  EndingTurn,
} from "@/lib/readings/trace-signals/outcomes/endings/types";
import type { RunEndings, RunSpan } from "@/lib/readings/trace-signals/outcomes/run-queries";
import {
  endingsReadOf,
  type RunModelCall,
  runEndedOnPendingTool,
} from "@/lib/readings/trace-signals/signals/cut-off";
import {
  type RunToolCall,
  runEndsOnHiddenError,
} from "@/lib/readings/trace-signals/signals/hidden-error";
import { endedInLoop } from "@/lib/readings/trace-signals/signals/loops";
import { detectHiddenErrors } from "../detect-result";
import { detectTimeLimitCut } from "../detect-run";
import { detectCallCircles, detectRepeatedCalls } from "../detect-session";
import { DEFAULT_PROBLEM_THRESHOLDS } from "../thresholds";
import { buildTimelines } from "../timeline";
import type { ModelCall, RunSummary, ToolCall } from "../types";
import { type BenchWindow, buildBench } from "./cases";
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

// ----- runs that end on their shape: looped_out, time_limit_cut, empty_answer -----

/** One bench session as task completion's readers see it: one turn, its run keyed by the session id. */
function readerInputs(window: BenchWindow) {
  const timelines = buildTimelines(window.rows);
  const summaries = new Map((window.runs ?? []).map((run) => [run.traceId, run]));
  const turns: EndingTurn[] = [];
  const runs = new Map<string, RunEndings>();
  for (const timeline of timelines) {
    const calls = [...timeline.calls].sort((a, b) => a.at - b.at);
    turns.push({
      turnId: timeline.sessionId,
      sessionId: timeline.sessionId,
      runId: timeline.sessionId,
      loop: endedInLoop(calls, DEFAULT_PROBLEM_THRESHOLDS),
    });
    const models = [...timeline.modelCalls].sort((a, b) => a.at - b.at);
    const traceId = models[0]?.traceId ?? calls[0]?.traceId ?? null;
    const summary = traceId === null ? undefined : summaries.get(traceId);
    runs.set(timeline.sessionId, {
      failed: summary?.failed ?? false,
      calls: models.map((model) => ({
        at: model.at,
        finishReason: model.finishReason ?? null,
        outputTokens: model.outputReported === false ? null : model.outputTokens,
        failed: model.failed === true,
      })),
      ...(summary ? { span: spanOf(summary, calls, models) } : {}),
    });
  }
  const context: EndingContext = {
    projectId: "bench",
    runs,
    endingsRead: endingsReadOf([...runs.values()].map((run) => run.calls)),
  };
  return { timelines, turns, context };
}

/**
 * A run's span as `loadRunEndings` reads it: the end of its last tool or model
 * call, capped at the run's end; the run's end while a tool call is still open.
 */
function spanOf(
  run: RunSummary,
  calls: readonly ToolCall[],
  models: readonly ModelCall[],
): RunSpan {
  const end = run.at + run.durationMs;
  const ends = [
    ...calls.map((call) => (call.outcome === "unfinished" ? end : call.at + (call.tookMs ?? 0))),
    ...models.map((model) => model.at + (model.tookMs ?? 0)),
  ];
  return {
    at: run.at,
    durationMs: run.durationMs,
    lastActiveAt: ends.length === 0 ? null : Math.min(end, Math.max(run.at, ...ends)),
  };
}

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

test("empty_answer: the planted runs fail on every domain; visible output and no usage fail no turn", async () => {
  for (const domain of BENCH_DOMAINS) {
    const empty = await failedBy(benchWindow(`${domain.id}/empty-answer`));
    assert.equal(empty.get("empty_answer")?.size, 12, domain.id);
    assert.deepEqual([...empty.keys()], ["empty_answer"], domain.id);
    for (const id of ["empty-answer-clean", "empty-answer-no-usage"]) {
      const failed = await failedBy(benchWindow(`${domain.id}/${id}`));
      assert.equal(failed.size, 0, `${domain.id}/${id}`);
    }
  }
});
