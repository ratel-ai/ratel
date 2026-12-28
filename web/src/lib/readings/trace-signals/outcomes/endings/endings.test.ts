import assert from "node:assert/strict";
import { test } from "node:test";
import {
  ENDING_READERS,
  type EndingContext,
  type EndingReader,
  type EndingTurn,
  readEndings,
} from "@/lib/readings/trace-signals/outcomes/endings";
import { FUSION_CAUSES, type FusionCause } from "@/lib/readings/trace-signals/outcomes/kinds";
import type { RunEndings } from "@/lib/readings/trace-signals/outcomes/run-queries";

/**
 * The silent-cause readers (`endings/`): one per cause, one pass, the first
 * cause per turn winning in the list's order.
 */

const turn = (turnId: string, runId: string | null = null): EndingTurn => ({
  turnId,
  sessionId: "s-1",
  runId,
});

const NO_RUNS: EndingContext = { projectId: "p-1", runs: new Map(), endingsRead: "finish_reason" };

const reader = (cause: FusionCause, turnIds: string[]): EndingReader => ({
  cause,
  read: async () => new Map(turnIds.map((id) => [id, cause])),
});

test("every silent cause has exactly one reader", () => {
  assert.deepEqual(ENDING_READERS.map((one) => one.cause).sort(), [...FUSION_CAUSES].sort());
});

test("the first reader in the list wins a turn two of them found, and each turn is counted once", async () => {
  const read = await readEndings([turn("a"), turn("b"), turn("c")], NO_RUNS, [
    reader("time_limit_cut", ["a"]),
    reader("no_answer", ["a", "b"]),
    reader("empty_answer", []),
  ]);
  assert.deepEqual(
    [...read.byTurn],
    [
      ["a", "time_limit_cut"],
      ["b", "no_answer"],
    ],
  );
  assert.deepEqual(read.turns, { time_limit_cut: 1, no_answer: 1, empty_answer: 0 });
  assert.deepEqual(read.failed, []);
});

test("a reader that throws is left out, and the others stand", async () => {
  const broken: EndingReader = {
    cause: "hidden_error",
    read: async () => Promise.reject(new Error("bad read")),
  };
  const read = await readEndings([turn("a")], NO_RUNS, [broken, reader("no_answer", ["a"])]);
  assert.deepEqual([...read.byTurn], [["a", "no_answer"]]);
  assert.deepEqual(read.turns, { no_answer: 1 });
  assert.deepEqual(
    read.failed.map((one) => one.cause),
    ["hidden_error"],
  );
});

test("the run readers: a cut-off run is no_answer, a run stopped at its limit is answer_cut, a failed run neither", async () => {
  const runs = new Map<string, RunEndings>([
    [
      "cut",
      {
        failed: false,
        calls: [
          { at: 0, finishReason: "tool-calls", outputTokens: 40, failed: false },
          { at: 9, finishReason: null, outputTokens: null, failed: false },
        ],
      },
    ],
    [
      "limit",
      {
        failed: false,
        calls: [{ at: 0, finishReason: "length", outputTokens: 4096, failed: false }],
      },
    ],
    [
      "failed",
      {
        failed: true,
        calls: [
          { at: 0, finishReason: "tool-calls", outputTokens: 40, failed: false },
          { at: 9, finishReason: null, outputTokens: null, failed: false },
        ],
      },
    ],
  ]);
  const read = await readEndings(
    [turn("t-cut", "cut"), turn("t-limit", "limit"), turn("t-failed", "failed"), turn("t-sdk")],
    { projectId: "p-1", runs, endingsRead: "finish_reason" },
  );
  assert.deepEqual(Object.fromEntries(read.byTurn), {
    "t-cut": "no_answer",
    "t-limit": "answer_cut",
  });
  // Runs whose endings cannot be read are read as nothing.
  const unread = await readEndings([turn("t-cut", "cut")], {
    projectId: "p-1",
    runs,
    endingsRead: null,
  });
  assert.equal(unread.byTurn.size, 0);
});

test("hidden_error: a run whose changing call, or last call, hides an error unretried can't be told; a lookup the agent went on from, a working retry, a failed run and no tool calls are not read", async () => {
  const call = (toolId: string, resultError: string | null = null) => ({
    toolId,
    at: 0,
    ok: true,
    resultError,
  });
  const tools = new Map([
    ["hidden", [call("list"), call("update_item", "denied"), call("read")]],
    ["retried", [call("update_item", "error"), call("update_item")]],
    ["old", [call("list"), call("update_item")]],
    ["lookup", [call("Bash:grep", "exception"), call("get_plan", "error"), call("update_item")]],
    ["ends-on-lookup", [call("update_item"), call("Bash:grep", "exception")]],
    ["failed", [call("update_item", "error")]],
  ]);
  const runs = new Map<string, RunEndings>([["failed", { failed: true, calls: [] }]]);
  const turns = ["hidden", "retried", "old", "lookup", "ends-on-lookup", "failed"].map((id) =>
    turn(`t-${id}`, id),
  );
  const read = await readEndings(turns, {
    projectId: "p-1",
    runs,
    endingsRead: "finish_reason",
    toolCalls: async () => tools,
  });
  // No labelled case shows that a hidden error failed a task, so none fails one.
  assert.equal(read.byTurn.size, 0);
  assert.deepEqual([...read.doubts].sort(), [
    ["t-ends-on-lookup", "hidden_error"],
    ["t-hidden", "hidden_error"],
  ]);
  // Without tool calls in the context, the reader reads nothing.
  const none = await readEndings(turns, NO_RUNS);
  assert.equal(none.byTurn.size, 0);
  assert.deepEqual(none.failed, []);
});

test("tool_pending: a run whose last model call asked for a tool that runs elsewhere and never started here is read; a started tool, a failed run, and a window with no tool calls are not", async () => {
  const model = (at: number, finishReason: string) => ({
    at,
    finishReason,
    outputTokens: 20,
    failed: false,
  });
  const asked = [model(0, "stop"), model(10_000, "tool_calls")];
  const runs = new Map<string, RunEndings>([
    ["pending", { failed: false, calls: asked }],
    ["in-app", { failed: false, calls: asked }],
    ["not-named", { failed: false, calls: asked }],
    // Both records written as the run closed, the helper's last: the answer is beside it.
    ["closed", { failed: false, calls: [model(9_900, "stop"), model(10_000, "tool_calls")] }],
    ["ran", { failed: false, calls: asked }],
    ["failed", { failed: true, calls: asked }],
  ]);
  const tool = (at: number) => ({ toolId: "save", at, ok: true, resultError: null });
  // Each run has its own session: a later run of the same one could have run the tool.
  const turns = ["pending", "in-app", "not-named", "closed", "ran", "failed"].map((id) => ({
    ...turn(`t-${id}`, id),
    sessionId: `s-${id}`,
  }));
  const read = await readEndings(turns, {
    projectId: "p-1",
    runs,
    endingsRead: "finish_reason",
    toolCalls: async () =>
      new Map([
        ["pending", [tool(4_000)]],
        ["ran", [tool(4_000), tool(12_000)]],
      ]),
    pendingTools: async () =>
      new Map([
        ["t-pending", ["save"]],
        ["t-in-app", ["show_form"]],
      ]),
  });
  assert.deepEqual(Object.fromEntries(read.byTurn), { "t-pending": "tool_pending" });
  // The app may run a tool itself, outside the trace: one the window never shows running proves nothing.
  assert.deepEqual(Object.fromEntries(read.doubts), {
    "t-in-app": "tool_pending",
    "t-not-named": "tool_pending",
  });
  // No tool call anywhere in the window: the agent may send only model calls, so nothing is read.
  const blind = await readEndings(turns, {
    projectId: "p-1",
    runs,
    endingsRead: "finish_reason",
    toolCalls: async () => new Map(),
  });
  assert.equal(blind.byTurn.size, 0);
});

test("claimed_without_action: a reply claiming an action no OK call of its kind made can't be told, and fails nothing; without captured replies the reader is unread", async () => {
  const turns: EndingTurn[] = [
    { ...turn("t-sent"), okTools: ["search_contacts"] },
    { ...turn("t-real"), okTools: ["send_email"] },
    { ...turn("t-admits"), okTools: [] },
    { ...turn("t-tr"), okTools: ["list_projects"] },
    { ...turn("t-done"), okTools: [] },
  ];
  const replies = new Map([
    ["t-sent", "I've sent the email to Ada."],
    ["t-real", "I've sent the email to Ada."],
    ["t-admits", "I couldn't send the email."],
    ["t-tr", "Projeyi sildim."],
    ["t-done", "Done."],
  ]);
  const read = await readEndings(turns, { ...NO_RUNS, replies });
  assert.equal(read.byTurn.size, 0);
  assert.deepEqual([...read.doubts.keys()].sort(), ["t-sent", "t-tr"]);
  // No run here has a model call, so nothing could show that a loop went unanswered.
  // The asks are not loaded here, so a refusal cannot be told from a right answer.
  assert.deepEqual(read.unread, ["looped_out", "could_not_do"]);
  const blind = await readEndings(turns, NO_RUNS);
  assert.equal(blind.byTurn.size, 0);
  assert.deepEqual([...blind.unread].sort(), [
    "claimed_without_action",
    "could_not_do",
    "looped_out",
  ]);
  assert.equal(blind.turns.claimed_without_action, undefined);
});

test("could_not_do: a reply that only refuses is in doubt, in a turn that only looked things up; the asks are loaded for those turns alone", async () => {
  const REFUSAL =
    "I can't book rentals: there's no rental tool connected. Purchasing handles them.";
  const turns: EndingTurn[] = [
    { ...turn("t-lookup"), okTools: ["get_project", "list_vendors"] },
    { ...turn("t-chat"), okTools: [] },
    { ...turn("t-changed"), okTools: ["get_project", "create_ticket"] },
    { ...turn("t-unknown-kind"), okTools: ["track_delivery"] },
    { ...turn("t-no-calls-known") },
    { ...turn("t-partial"), okTools: ["get_project"] },
    { ...turn("t-how-to"), okTools: ["get_project"] },
    { ...turn("t-no-ask"), okTools: ["get_project"] },
    { ...turn("t-missing"), okTools: ["get_project"] },
    { ...turn("t-rule"), okTools: ["get_order"] },
  ];
  const replies = new Map(turns.map(({ turnId }) => [turnId, REFUSAL]));
  replies.set("t-partial", "I can't book rentals, but the lift you own is free on Thursday.");
  replies.set("t-missing", "I couldn't find the lift on that project.");
  replies.set("t-rule", "I can't cancel orders that have already shipped.");
  const loaded: string[][] = [];
  const read = await readEndings(turns, {
    ...NO_RUNS,
    replies,
    asks: async (ids) => {
      loaded.push([...ids]);
      return new Map(
        ids
          .filter((id) => id !== "t-no-ask")
          .map((id) => [id, id === "t-how-to" ? "How do I book a rental?" : "Book a boom lift."]),
      );
    },
  });
  // Nothing checks whether "I can't" is true, so it fails no turn; what is missing or forbidden names no ability.
  assert.equal(read.byTurn.size, 0);
  assert.deepEqual(Object.fromEntries(read.doubts), {
    "t-lookup": "could_not_do",
    "t-chat": "could_not_do",
    "t-missing": "no_data",
    "t-rule": "limited",
  });
  assert.deepEqual(loaded, [["t-lookup", "t-chat", "t-how-to", "t-no-ask", "t-missing", "t-rule"]]);
  // Another reader's cause for the same turn wins.
  const both = await readEndings(
    turns,
    { ...NO_RUNS, replies, asks: async (ids) => new Map(ids.map((id) => [id, "Book a lift."])) },
    [
      ...ENDING_READERS,
      { cause: "hidden_error", read: async () => new Map([["t-missing", "hidden_error"]]) },
    ],
  );
  assert.equal(both.byTurn.get("t-missing"), "hidden_error");
  assert.equal(both.doubts.has("t-missing"), false);
});

test("empty_answer: a run that wrote nothing is read; a captured reply says the count is wrong", async () => {
  const asked = { at: 0, finishReason: "tool_calls", outputTokens: 20, failed: false };
  const empty = { at: 1, finishReason: "stop", outputTokens: 0, failed: false };
  const runs = new Map<string, RunEndings>(
    ["none", "replied"].map((id) => [id, { failed: false, calls: [asked, empty] }]),
  );
  const read = await readEndings([turn("t-none", "none"), turn("t-replied", "replied")], {
    projectId: "p-1",
    runs,
    endingsRead: "finish_reason",
    replies: new Map([["t-replied", "The site opens at 7."]]),
  });
  assert.deepEqual(Object.fromEntries(read.byTurn), { "t-none": "empty_answer" });
  assert.deepEqual(Object.fromEntries(read.doubts), { "t-replied": "empty_answer" });
});
