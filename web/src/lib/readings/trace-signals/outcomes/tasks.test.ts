import assert from "node:assert/strict";
import { test } from "node:test";
import { FUSION_CAUSES, TASK_REASONS } from "@/lib/readings/trace-signals/outcomes/kinds";
import { type ModelTurn, taskInputs } from "@/lib/readings/trace-signals/outcomes/model-read";
import type { QuestionTurn } from "@/lib/readings/trace-signals/outcomes/questions";
import {
  foldCalls,
  TASK_QUESTION,
  taskContent,
  taskVerdictOf,
} from "@/lib/readings/trace-signals/outcomes/task-question";
import {
  segmentTasks,
  type TaskTurn,
  type TaskVerdict,
  taskOutcome,
  tierOf,
} from "@/lib/readings/trace-signals/outcomes/tasks";

let n = 0;
function turn(over: Partial<TaskTurn> = {}): TaskTurn {
  n += 1;
  return {
    turnId: `t-${String(n).padStart(3, "0")}`,
    startedAt: new Date(Date.parse("2026-09-01T09:00:00Z") + n * 60_000),
    endedAt: new Date(Date.parse("2026-09-01T09:00:30Z") + n * 60_000),
    okCalls: 1,
    failedCalls: 0,
    streaks: 0,
    unmetSearches: 0,
    ...over,
  };
}

test("a request starts a task, a message that is not one joins the task before it, and without words every turn is its own task", () => {
  const ask = turn({ request: true });
  const fix = turn({ request: false });
  const thanks = turn({ request: false, okCalls: 0 });
  const next = turn({ request: true });
  const tasks = segmentTasks([next, thanks, ask, fix]);
  assert.deepEqual(
    tasks.map((t) => [t.taskId, t.turnIds, t.goalSource]),
    [
      [ask.turnId, [ask.turnId, fix.turnId, thanks.turnId], "request"],
      [next.turnId, [next.turnId], "request"],
    ],
  );

  const searched = turn({ request: null, searches: 2 });
  const direct = turn({ request: null, searches: 0 });
  // A turn that only searched is no task; one whose search no tool fits is.
  const only = turn({ request: null, searches: 1, okCalls: 0 });
  const unfit = turn({ request: null, searches: 1, okCalls: 0, unmetSearches: 1 });
  assert.deepEqual(
    segmentTasks([searched, direct, only, unfit]).map((t) => [t.taskId, t.goalSource]),
    [
      [searched.turnId, "search"],
      [direct.turnId, "none"],
      [unfit.turnId, "search"],
    ],
  );
});

test("without a model's reading, a follow-up read by rule joins the task before it; a model's reading wins", () => {
  const sizes = (...turns: TaskTurn[]) => segmentTasks(turns).map((task) => task.turnIds.length);
  const failed = () => turn({ okCalls: 0, failedCalls: 1, streaks: 1, result: "failed" });
  const worked = () => turn({ result: "completed" });
  for (const followUp of ["retry", "repeat"] as const) {
    assert.deepEqual(sizes(failed(), turn({ followUp })), [2], followUp);
    assert.deepEqual(sizes(turn({ okCalls: 0, result: null }), turn({ followUp })), [2], followUp);
    // After a turn that succeeded it is a fresh look, not the same task.
    assert.deepEqual(sizes(worked(), turn({ followUp })), [1, 1], followUp);
  }
  for (const followUp of ["objection", "pause"] as const)
    assert.deepEqual(sizes(worked(), turn({ followUp })), [2], followUp);
  assert.deepEqual(sizes(failed(), turn({ followUp: "retry", request: true })), [1, 1]);
  assert.deepEqual(sizes(turn({ followUp: "objection" })), [1], "nothing before it to join");

  // The last turn decides, and a rule's join is marked.
  const [task] = segmentTasks([failed(), turn({ followUp: "retry", result: "completed" })]);
  assert.equal(task!.joinedByRule, true);
  assert.equal(taskOutcome(task!, task!.turns, null).result, "completed_after_friction");
  assert.equal(segmentTasks([worked(), turn({ request: false })])[0]!.joinedByRule, false);
});

test("the tier says how much a task could be read from", () => {
  assert.equal(tierOf("none", [turn()]), "t0");
  assert.equal(tierOf("search", [turn()]), "t1");
  assert.equal(tierOf("request", [turn()]), "t2");
  assert.equal(tierOf("request", [turn(), turn({ satisfaction: "satisfied" })]), "t3");
});

test("the person walking away decides first: escalated on any turn, gave up or took over on the last", () => {
  const request = { goalSource: "request" as const };
  assert.equal(
    taskOutcome(
      request,
      [turn({ reaction: "asks_human" }), turn({ satisfaction: "satisfied" })],
      null,
    ).reason,
    "escalated",
  );
  assert.deepEqual(
    [
      taskOutcome(request, [turn({ reaction: "gives_up" })], null).reason,
      taskOutcome(request, [turn({ reaction: "takes_over" })], null).reason,
    ],
    ["gave_up", "took_over"],
  );
  // Even a model saying the goal was achieved does not outrank the person.
  const over = taskOutcome(request, [turn({ reaction: "gives_up" })], {
    answer: "achieved",
    probability: 0.99,
  });
  assert.deepEqual([over.result, over.reason, over.source], ["not_completed", "gave_up", "model"]);
});

test("a correct refusal, a last turn with nothing working, and a last turn that failed or went wrong are not completed, each with its reason", () => {
  const goal = { goalSource: "request" as const };
  assert.deepEqual(
    pick(
      taskOutcome(goal, [turn({ result: "refused", cause: "correct_refusal", okCalls: 0 })], null),
    ),
    ["not_completed", "refused", "correct_refusal"],
  );
  assert.deepEqual(
    pick(
      taskOutcome(
        goal,
        [turn({ okCalls: 0, failedCalls: 2, streaks: 1, cause: "bad_arguments" })],
        null,
      ),
    ),
    ["not_completed", "failed_call", "bad_arguments"],
  );
  assert.deepEqual(pick(taskOutcome(goal, [turn({ okCalls: 0, unmetSearches: 1 })], null)), [
    "not_completed",
    "no_tool",
    "missing_capability",
  ]);
  assert.deepEqual(
    pick(
      taskOutcome(
        goal,
        [turn({ result: "completed_wrong", resultSource: "model", cause: "misread_request" })],
        null,
      ),
    ),
    ["not_completed", "wrong_action", "misread_request"],
  );
  assert.deepEqual(
    pick(
      taskOutcome(
        goal,
        [turn({ result: "completed_wrong", resultSource: "model", cause: "incomplete" })],
        null,
      ),
    ),
    ["not_completed", "did_part", "incomplete"],
  );
  assert.deepEqual(pick(taskOutcome(goal, [turn({ satisfaction: "unsatisfied" })], null)), [
    "not_completed",
    "unsatisfied",
    null,
  ]);
  // A changed mind is not an objection.
  assert.equal(
    taskOutcome(goal, [turn({ satisfaction: "unsatisfied", reaction: "new_request" })], null)
      .result,
    "completed",
  );
});

test("the task question decides when the trace and the person say nothing against it; unsure reads as can't tell", () => {
  const search = { goalSource: "search" as const };
  const ok = [turn({ okCalls: 3 })];
  assert.deepEqual(pick(taskOutcome(search, ok, { answer: "not_achieved", probability: 0.92 })), [
    "not_completed",
    "goal_missed",
    null,
  ]);
  assert.deepEqual(pick(taskOutcome(search, ok, { answer: "partly", probability: 0.9 })), [
    "not_completed",
    "did_part",
    "incomplete",
  ]);
  assert.equal(
    taskOutcome(search, ok, { answer: "not_achieved", probability: 0.6 }).result,
    "unknown",
  );
  assert.equal(
    taskOutcome(search, ok, { answer: "cant_tell", probability: 0.95 }).result,
    "unknown",
  );
  const achieved = taskOutcome(search, ok, { answer: "achieved", probability: 0.95 });
  assert.deepEqual(
    [achieved.result, achieved.checked, achieved.tier, achieved.source],
    ["completed", true, "t1", "model"],
  );
});

test("completed after friction when something failed or was objected to on the way; unchecked when nothing read the goal", () => {
  const goal = { goalSource: "request" as const };
  const friction = taskOutcome(
    goal,
    [turn({ streaks: 1, failedCalls: 1 }), turn({ satisfaction: "satisfied" })],
    null,
  );
  assert.deepEqual([friction.result, friction.checked], ["completed_after_friction", true]);
  const corrected = taskOutcome(
    goal,
    [
      turn({ reaction: "corrects", result: "completed_wrong", resultSource: "model" }),
      turn({ reaction: "satisfied", satisfaction: "satisfied" }),
    ],
    null,
  );
  assert.equal(corrected.result, "completed_after_friction");

  const traceOnly = taskOutcome({ goalSource: "none" }, [turn({ okCalls: 4 })], null);
  assert.deepEqual(
    [traceOnly.result, traceOnly.checked, traceOnly.tier, traceOnly.source],
    ["completed", false, "t0", "rule"],
  );
  assert.equal(
    taskOutcome({ goalSource: "none" }, [turn({ okCalls: 0 })], null).result,
    "unknown",
    "nothing worked and nothing failed",
  );
});

test("a task completed after friction says what got in the way, the most telling first", () => {
  const goal = { goalSource: "request" as const };
  const of = (turns: TaskTurn[]) => {
    const outcome = taskOutcome(goal, turns, null);
    return [outcome.result, outcome.reason, outcome.cause];
  };
  assert.deepEqual(
    of([
      turn({ streaks: 1, failedCalls: 1, cause: "bad_arguments" }),
      turn({ reaction: "corrects", satisfaction: "unsatisfied", cause: "misread_request" }),
      turn({ satisfaction: "satisfied" }),
    ]),
    ["completed_after_friction", "corrected", "misread_request"],
    "a correction outranks a failed call before it",
  );
  assert.deepEqual(of([turn({ reaction: "repeats" }), turn({ satisfaction: "satisfied" })]), [
    "completed_after_friction",
    "repeated",
    null,
  ]);
  assert.deepEqual(of([turn({ streaks: 1, failedCalls: 1, cause: "tool_fault" }), turn()]), [
    "completed_after_friction",
    "recovered_call",
    "tool_fault",
  ]);
  // Searching again is not friction.
  assert.deepEqual(of([turn({ unmetSearches: 1, okCalls: 0 }), turn()]), ["completed", null, null]);
  assert.deepEqual(of([turn(), turn({ satisfaction: "satisfied" })]), ["completed", null, null]);
});

test("the task question's content: the goal, every exchange with repeated calls folded, and what the person said after", () => {
  assert.equal(foldCalls([]), "nothing");
  assert.equal(
    foldCalls([
      { tool: "update_task", outcome: "ok" },
      { tool: "update_task", outcome: "ok" },
      { tool: "update_task", outcome: "error", error: "validation_failed" },
      { tool: "add_task_comment", outcome: "ok" },
    ]),
    "update_task (ok) ×2; update_task (error: validation_failed); add_task_comment (ok)",
  );
  const content = taskContent({
    taskId: "t1",
    goal: { source: "request", text: "set the due date of all sprint 14 tasks to Friday" },
    exchanges: [
      {
        message: null,
        calls: [
          { tool: "filter_tasks", outcome: "ok" },
          { tool: "update_task", outcome: "ok" },
          { tool: "update_task", outcome: "ok" },
        ],
        reply: null,
      },
      {
        message: "only 2 changed, there are 9",
        calls: Array.from({ length: 7 }, () => ({ tool: "update_task", outcome: "ok" as const })),
        reply: null,
      },
    ],
    next: "now they're all Friday, thanks",
  });
  assert.equal(
    content,
    [
      "Goal, as the person asked: set the due date of all sprint 14 tasks to Friday",
      "The agent did: filter_tasks (ok); update_task (ok) ×2",
      "The person then said: only 2 changed, there are 9",
      "The agent did: update_task (ok) ×7",
      "After that the person said: now they're all Friday, thanks",
    ].join("\n"),
  );
  const searched = taskContent({
    taskId: "t2",
    goal: { source: "search", queries: ["update task status to done"] },
    exchanges: [
      { message: null, calls: [{ tool: "add_task_comment", outcome: "ok" }], reply: null },
    ],
    next: null,
  });
  assert.equal(
    searched,
    "Goal, as the agent searched its tools for it:\n1. update task status to done\nThe agent did: add_task_comment (ok)",
  );
  assert.deepEqual(
    TASK_QUESTION.options?.map((o) => o.option),
    ["achieved", "partly", "not_achieved", "cant_tell"],
  );
});

test("a stored answer reads back as a task verdict; an abstention as unknown", () => {
  assert.deepEqual(taskVerdictOf({ answer: "partly", probability: 0.91 }), {
    answer: "partly",
    probability: 0.91,
  });
  assert.deepEqual(taskVerdictOf({ answer: "unknown", probability: null }), {
    answer: "unknown",
    probability: null,
  });
  assert.equal(taskVerdictOf(undefined), null);
});

function pick(outcome: ReturnType<typeof taskOutcome>): [string, string | null, string | null] {
  return [outcome.result, outcome.reason, outcome.cause];
}

test("a task whose last answer was cut at the output limit was not completed, for that reason", () => {
  const outcome = taskOutcome(
    { goalSource: "none" },
    [turn({ okCalls: 3, result: "failed", resultSource: "rule", cause: "answer_cut" })],
    null,
  );
  assert.deepEqual(
    [outcome.result, outcome.reason, outcome.cause, outcome.source],
    ["not_completed", "answer_cut", "answer_cut", "rule"],
  );
});

test("a task whose last run ended without an answer was not completed, for that reason, though its calls worked", () => {
  const outcome = taskOutcome(
    { goalSource: "none" },
    [turn({ okCalls: 3, result: "failed", resultSource: "rule", cause: "no_answer" })],
    null,
  );
  assert.deepEqual(
    [outcome.result, outcome.reason, outcome.cause, outcome.source],
    ["not_completed", "no_answer", "no_answer", "rule"],
  );
  // The same turn with no reading of how its run ended: completed, as before.
  assert.equal(
    taskOutcome({ goalSource: "none" }, [turn({ okCalls: 3 })], null).result,
    "completed",
  );
});

test("every silent cause is a task reason of its own name, and a turn that failed on one gives that reason", () => {
  for (const cause of FUSION_CAUSES) {
    assert.ok((TASK_REASONS as readonly string[]).includes(cause), `${cause} is a task reason`);
    const outcome = taskOutcome(
      { goalSource: "none" },
      [turn({ okCalls: 3, result: "failed", resultSource: "rule", cause })],
      null,
    );
    assert.deepEqual(pick(outcome), ["not_completed", cause, cause]);
  }
});

test("a session that ends on three searches or more with no call is one task we can't tell; fewer, or work after them, make none", () => {
  const only = (searches: number, more: Partial<TaskTurn> = {}) =>
    turn({ request: null, searches, okCalls: 0, ...more });
  const lost = only(5);
  const [task, ...others] = segmentTasks([lost]);
  assert.equal(others.length, 0);
  assert.deepEqual(task?.turnIds, [lost.turnId]);
  const outcome = taskOutcome(task!, task!.turns, null);
  assert.deepEqual([outcome.result, outcome.reason, outcome.tier], ["unknown", null, "t1"]);
  assert.equal(segmentTasks([only(3)]).length, 1);
  assert.equal(segmentTasks([only(1)]).length, 0);
  assert.equal(segmentTasks([only(2)]).length, 0);
  // The searches led to work: the work is the task.
  const search = only(5);
  const work = turn({ request: null });
  assert.deepEqual(
    segmentTasks([search, work]).map((one) => one.taskId),
    [work.turnId],
  );
  // A retry that only searched changes nothing about the task before it.
  const failed = turn({ request: null, okCalls: 0, failedCalls: 1, streaks: 1, result: "failed" });
  const retry = only(4, { followUp: "retry" });
  assert.deepEqual(
    segmentTasks([failed, retry]).map((one) => one.turnIds),
    [[failed.turnId]],
  );
});

test("the task question is not asked about searches that led nowhere", () => {
  const modelTurn = (searchEvents: string[], calls: ModelTurn["calls"]): ModelTurn => ({
    turnId: "t1",
    sessionId: "s1",
    startedAt: new Date(0),
    turnKey: null,
    calls,
    unmetSearchEvents: [],
    searchEvents,
    rule: { failedCalls: 0, unmetSearches: 0, cause: null },
  });
  const read: QuestionTurn = {
    turnId: "t1",
    request: null,
    calls: [],
    reply: null,
    previous: null,
    next: null,
    unmetQueries: [],
  };
  const events = ["e1", "e2", "e3", "e4"];
  const queries = new Map(events.map((id) => [id, "book a room"]));
  const asked = (turn: ModelTurn) => taskInputs([turn], [read], new Map(), queries, true).length;
  assert.equal(asked(modelTurn(events, [])), 0);
  assert.equal(asked(modelTurn(events, [{ tool: "book_room", outcome: "ok", error: null }])), 1);
});

test("a task that ends on a reply that something is missing is one we can't tell; a failure and a word of thanks decide it", () => {
  const of = (more: Partial<TaskTurn>, answer: TaskVerdict | null = null) => {
    const last = turn({ request: null, result: "completed", doubt: "no_data", ...more });
    const out = taskOutcome({ goalSource: "none" }, [last], answer);
    return [out.result, out.reason];
  };
  assert.deepEqual(of({}), ["unknown", null]);
  assert.deepEqual(
    of({ okCalls: 0, failedCalls: 1, streaks: 1, result: "failed", cause: "tool_fault" }),
    ["not_completed", "failed_call"],
  );
  assert.deepEqual(of({ failedCalls: 1, streaks: 1, result: "failed", cause: "tool_fault" }), [
    "not_completed",
    "failed_call",
  ]);
  assert.deepEqual(of({ satisfaction: "satisfied" }), ["completed", null]);
  assert.deepEqual(of({}, { answer: "achieved", probability: 0.95 }), ["completed", null]);
  assert.deepEqual(of({}, { answer: "not_achieved", probability: 0.95 }), [
    "not_completed",
    "goal_missed",
  ]);
  // The same ask again after it is the same task, and its last turn decides.
  const missing = turn({ request: null, result: "completed", doubt: "no_data" });
  const again = turn({ request: null, result: "completed", followUp: "repeat" });
  const [task, ...others] = segmentTasks([missing, again]);
  assert.equal(others.length, 0);
  assert.equal(taskOutcome(task!, task!.turns, null).result, "completed");
});

test("an objection guessed from the next reply fails no task: it is unknown until the person or the model says more", () => {
  const of = (turns: TaskTurn[], verdict: TaskVerdict | null = null) => {
    const { result, reason } = taskOutcome({ goalSource: "none" }, turns, verdict);
    return [result, reason];
  };
  for (const replyReaction of ["corrects", "repeats", "asks_human"]) {
    assert.deepEqual(of([turn({ replyReaction })]), ["unknown", null], replyReaction);
    assert.deepEqual(
      of([turn({ replyReaction })], { answer: "achieved", probability: 0.9 })[0] === "unknown",
      false,
      replyReaction,
    );
    // The person's own words decide it.
    assert.deepEqual(of([turn({ replyReaction, satisfaction: "satisfied" })])[0], "completed");
  }
  assert.deepEqual(of([turn({ replyReaction: "corrects", satisfaction: "unsatisfied" })]), [
    "not_completed",
    "wrong_action",
  ]);
  assert.deepEqual(of([turn({ reaction: "corrects" })]), ["not_completed", "wrong_action"]);
  // A failure the trace shows still fails.
  assert.deepEqual(
    of([turn({ replyReaction: "corrects", okCalls: 0, failedCalls: 1, result: "failed" })]),
    ["not_completed", "failed_call"],
  );
  // Corrected on the way, then done: friction, as before.
  assert.deepEqual(of([turn({ replyReaction: "corrects" }), turn({ result: "completed" })]), [
    "completed_after_friction",
    "corrected",
  ]);
});
