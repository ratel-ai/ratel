import assert from "node:assert/strict";
import { test } from "node:test";
import { emptyOverview, type TaskExample } from "@/lib/views/traces/sentiment/overview";
import {
  type SentimentPageModel,
  unavailableSentimentPage,
} from "@/lib/views/traces/sentiment/page-model";
import { DEFAULT_SENTIMENT_QUERY } from "@/lib/views/traces/sentiment/page-paths";
import { REQUEST_MAX_CHARS, withTaskRequests } from "@/lib/views/traces/sentiment/task-requests";

function example(taskId: string, turnIds: string[]): TaskExample {
  return {
    taskId,
    sessionId: "s",
    turnIds,
    turns: turnIds.length,
    turnId: turnIds.at(-1)!,
    startedAt: "2026-09-02T10:00:00.000Z",
    endedAt: "2026-09-02T10:01:00.000Z",
    costUsd: null,
    tokens: null,
    cause: "tool_fault",
    extraTurns: null,
  };
}

function model(...rows: TaskExample[][]): SentimentPageModel {
  const page = unavailableSentimentPage("p1", 30, DEFAULT_SENTIMENT_QUERY);
  return {
    ...page,
    state: "ready",
    overview: {
      ...emptyOverview(),
      groups: [
        {
          key: "not_completed:failed_call",
          result: "not_completed",
          reason: "failed_call",
          tasks: 2,
          sessions: 1,
          costUsd: null,
          tokens: null,
          timeMs: 0,
          extraTurns: 0,
          lastSeen: null,
          moreRows: 0,
          taskIds: rows.flat().map((example) => example.taskId),
          rows: rows.map((examples, i) => ({
            key: `row-${i}`,
            cause: "tool_fault",
            tool: null,
            readBy: "rule",
            tasks: examples.length,
            sessions: 1,
            costUsd: null,
            tokens: null,
            timeMs: 0,
            extraTurns: 0,
            lastSeen: null,
            avoidable: "tool_owner",
            examples,
            taskIds: examples.map((example) => example.taskId),
          })),
        },
      ],
    },
  };
}

const examplesOf = (page: SentimentPageModel) =>
  page.overview.groups.flatMap((group) => group.rows.flatMap((row) => row.examples));

test("each task shown gets its first turn's request, read once, cut short; none sent reads null", async () => {
  const asked: string[][] = [];
  const page = await withTaskRequests(
    model([example("a", ["a1", "a2"]), example("b", ["b1"])], [example("a", ["a1", "a2"])]),
    true,
    async (turnIds) => {
      asked.push(turnIds);
      return new Map([["a1", "x".repeat(REQUEST_MAX_CHARS + 50)]]);
    },
  );
  assert.deepEqual(asked, [["a1", "b1"]], "first turns only, each once");
  const [a, b, again] = examplesOf(page);
  assert.equal(a!.request!.length, REQUEST_MAX_CHARS);
  assert.ok(a!.request!.endsWith("…"));
  assert.equal(b!.request, null);
  assert.equal(again!.request, a!.request);
  assert.equal(a!.requestWithheld, false);
});

test("a reader who may not read people's text gets no request, and the row says it was withheld", async () => {
  let read = false;
  const page = await withTaskRequests(model([example("a", ["a1"])]), false, async () => {
    read = true;
    return new Map();
  });
  assert.equal(read, false, "nothing is read");
  const [a] = examplesOf(page);
  assert.equal(a!.request, null);
  assert.equal(a!.requestWithheld, true);
});
