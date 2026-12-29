import assert from "node:assert/strict";
import { test } from "node:test";
import type { StepDraft } from "@/lib/ledger/types";
import { loopedOut, loopOfSteps } from "@/lib/readings/trace-signals/outcomes/endings/looped-out";
import type {
  EndingContext,
  EndingTurn,
} from "@/lib/readings/trace-signals/outcomes/endings/types";
import type { RunEndings } from "@/lib/readings/trace-signals/outcomes/run-queries";

/** `looped_out`: a turn whose run ended inside a loop, with no answer after it. */

const T0 = Date.UTC(2026, 8, 1, 9);

const step = (ordinal: number, toolId: string, outcome: "ok" | "error" = "ok"): StepDraft =>
  ({
    ordinal,
    kind: "invoke",
    targetId: toolId,
    targetType: "tool",
    occurredAt: new Date(T0 + ordinal * 1_000),
    outcome,
    tookMs: 100,
  }) as StepDraft;

const stepsOf = (...tools: string[]) => tools.map((tool, i) => step(i, tool));

const turnOf = (turnId: string, steps: StepDraft[], runId: string | null = null): EndingTurn => ({
  turnId,
  sessionId: "s-1",
  runId,
  loop: loopOfSteps(steps),
});

const contextOf = (runs: Record<string, RunEndings> = {}): EndingContext => ({
  projectId: "p-1",
  runs: new Map(Object.entries(runs)),
  endingsRead: "finish_reason",
});

const modelCall = (at: number, finishReason: string | null, outputTokens = 20) => ({
  at,
  finishReason,
  outputTokens,
  failed: false,
});

const LOOP = stepsOf("plan", "search", "search", "search", "search", "search");
const LAST_AT = T0 + 5_000;

test("the loop of a turn's steps is read from its tool calls; search and agent steps are not calls", () => {
  assert.equal(loopOfSteps(LOOP)?.kind, "repeated_call");
  assert.equal(
    loopOfSteps([...LOOP, { ...step(6, "x"), kind: "search", targetId: null } as StepDraft])?.kind,
    "repeated_call",
  );
  assert.equal(loopOfSteps(stepsOf("search", "search", "search", "search", "save")), null);
});

test("a turn whose run ends inside a loop, with no answer after it, is looped_out", async () => {
  const read = await loopedOut.read(
    [turnOf("t-1", LOOP, "r-1")],
    contextOf({ "r-1": { failed: false, calls: [modelCall(LAST_AT - 500, "tool_calls")] } }),
  );
  assert.deepEqual([...read], [["t-1", "looped_out"]]);
});

test("a loop is not a failure where nothing shows whether an answer followed", async () => {
  const read = await loopedOut.read(
    [
      turnOf("no-run", LOOP),
      turnOf("run-not-loaded", LOOP, "r-missing"),
      turnOf("no-model-calls", LOOP, "r-silent"),
      turnOf("ending-not-reported", LOOP, "r-bare"),
    ],
    contextOf({
      "r-silent": { failed: false, calls: [] },
      "r-bare": {
        failed: false,
        calls: [
          modelCall(LAST_AT - 500, "tool_calls"),
          { at: LAST_AT + 2_000, finishReason: null, outputTokens: null, failed: false },
        ],
      },
    }),
  );
  assert.equal(read.size, 0);
});

test("the reader needs a run with model calls in the window", () => {
  assert.equal(loopedOut.readable?.(contextOf()), false);
  assert.equal(loopedOut.readable?.(contextOf({ "r-1": { failed: false, calls: [] } })), false);
  assert.equal(
    loopedOut.readable?.(
      contextOf({ "r-1": { failed: false, calls: [modelCall(LAST_AT, "stop")] } }),
    ),
    true,
  );
});

test("a loop the agent left and then finished the work is not read", async () => {
  const read = await loopedOut.read(
    [turnOf("t-1", [...LOOP, step(6, "save")]), turnOf("t-2", stepsOf("a", "b", "c"))],
    contextOf(),
  );
  assert.equal(read.size, 0);
});

test("a model answer after the last tool call clears the loop; a last call asking for a tool does not", async () => {
  const read = await loopedOut.read(
    [turnOf("answered", LOOP, "r-answered"), turnOf("capped", LOOP, "r-capped")],
    contextOf({
      "r-answered": {
        failed: false,
        calls: [modelCall(LAST_AT - 500, "tool_calls"), modelCall(LAST_AT + 2_000, "stop")],
      },
      "r-capped": {
        failed: false,
        calls: [modelCall(LAST_AT - 500, "tool_calls"), modelCall(LAST_AT + 200, "tool_calls")],
      },
    }),
  );
  assert.deepEqual([...read], [["capped", "looped_out"]]);
});

test("a run with an error is a failure the rules already read", async () => {
  const read = await loopedOut.read(
    [turnOf("t-1", LOOP, "r-1")],
    contextOf({ "r-1": { failed: true, calls: [modelCall(LAST_AT - 500, "tool_calls")] } }),
  );
  assert.equal(read.size, 0);
});

test("a run that closes on a tool it may speak through can't tell; one still asking for more is looped_out", async () => {
  const steps = stepsOf("post_message", "post_message", "post_message", "post_message");
  const lastAt = T0 + 3_000;
  const read = await loopedOut.read(
    [turnOf("said", steps, "r-said"), turnOf("asking", steps, "r-asking")],
    contextOf({
      "r-said": { failed: false, calls: [modelCall(lastAt - 500, "tool_calls")] },
      "r-asking": {
        failed: false,
        calls: [modelCall(lastAt - 500, "tool_calls"), modelCall(lastAt + 200, "tool_calls")],
      },
    }),
  );
  assert.deepEqual(
    [...read],
    [
      ["said", "cant_tell"],
      ["asking", "looped_out"],
    ],
  );
});

test("a loop of lookups fails, also where the verb is no known one; a tool of unknown work can't tell", async () => {
  const ending = async (tool: string) => {
    const read = await loopedOut.read(
      [turnOf("t", stepsOf(tool, tool, tool, tool), "r")],
      contextOf({ r: { failed: false, calls: [modelCall(T0 + 2_500, "tool_calls")] } }),
    );
    return read.get("t");
  };
  for (const tool of ["grep_repo", "glob", "list_files", "web__browse"])
    assert.equal(await ending(tool), "looped_out", tool);
  for (const tool of ["respond", "final_answer", "concat_and_reply"])
    assert.equal(await ending(tool), "cant_tell", tool);
});
