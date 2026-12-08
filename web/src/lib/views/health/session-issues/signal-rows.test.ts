import assert from "node:assert/strict";
import { test } from "node:test";
import { PROBLEM_GROUPS } from "@/lib/readings/trace-problems/groups";
import { SIGNAL_KINDS } from "@/lib/readings/trace-signals/view";
import { issue } from "@/lib/views/fixes/test-fixtures";
import {
  healthGroupCounts,
  healthIssueRows,
  type MatchableIssue,
  SIGNAL_SESSION_GROUP,
  sameIssue,
} from "./signal-rows";

/**
 * Agent health's own issues on the Session issues page: every kind has a
 * group (or stays on Intents on purpose), one a session issue already tells
 * is named in that issue's Panel, and the rest are rows that open on Agent health.
 */

const session = (
  id: string,
  kind: MatchableIssue["kind"],
  toolIds: string[],
  metrics: MatchableIssue["metrics"] = {},
): MatchableIssue => ({ id, kind, toolIds, metrics });

test("every kind of Agent health issue has a group; the two about intents stay on Intents", () => {
  for (const kind of SIGNAL_KINDS) {
    const group = SIGNAL_SESSION_GROUP[kind];
    assert.ok(group === null || PROBLEM_GROUPS.includes(group), kind);
  }
  // The six after the two about intents are this build's own kinds, read from runs without content: left to Agent health.
  assert.deepEqual(
    SIGNAL_KINDS.filter((kind) => SIGNAL_SESSION_GROUP[kind] === null),
    [
      "fragmented_intents",
      "cooccurring_intents",
      "release_failing",
      "caller_misuse",
      "tool_mostly_failing",
      "gave_up_after_failure",
      "stalled_calls",
      "telemetry_gap",
    ],
  );
  // As decided: a tool chain and a task's fixed chain are repeated work, an unstable intent is about the tools.
  assert.deepEqual(
    [
      SIGNAL_SESSION_GROUP.sequence_chain,
      SIGNAL_SESSION_GROUP.workflow_fixed_chain,
      SIGNAL_SESSION_GROUP.unstable_intent,
    ],
    ["repeated_work", "repeated_work", "tools"],
  );
  // Agent health has nothing that is an outage: only the events show a burst.
  assert.equal(
    SIGNAL_KINDS.some((kind) => SIGNAL_SESSION_GROUP[kind] === "outages"),
    false,
  );
});

test("an issue of Agent health and a session issue are the same when they tell one thing about one tool", () => {
  const loop = issue({ id: "i-loop", kind: "error_loop", toolIds: ["flaky_api"] });
  assert.equal(
    sameIssue(loop, session("error_group:flaky_api|k", "error_group", ["flaky_api"])),
    true,
  );
  assert.equal(
    sameIssue(
      loop,
      session("retry_while_failing:flaky_api|k", "retry_while_failing", ["flaky_api"]),
    ),
    true,
  );
  // Another tool, or another kind of issue about the same tool.
  assert.equal(sameIssue(loop, session("error_group:other|k", "error_group", ["other"])), false);
  assert.equal(sameIssue(loop, session("slow_call:flaky_api", "slow_call", ["flaky_api"])), false);
  assert.equal(
    sameIssue(
      issue({ id: "i-slow", kind: "latency_outlier", toolIds: ["lookup_order"] }),
      session("slow_call:lookup_order", "slow_call", ["lookup_order"]),
    ),
    true,
  );
  assert.equal(
    sameIssue(
      issue({ id: "i-rep", kind: "repeat_invoke", toolIds: ["list_tickets"] }),
      session("repeated_call:list_tickets", "repeated_call", ["list_tickets"]),
    ),
    true,
  );
  // A name the agent asks for that is no tool: the session issue keeps the name.
  const unknown = issue({
    id: "i-unknown",
    kind: "unknown_tool",
    subjectKey: "lookup_client",
    toolIds: [],
  });
  assert.equal(
    sameIssue(
      unknown,
      session("guessed_tool:lookup_client>find_customer", "guessed_tool", ["find_customer"], {
        requested: "lookup_client",
      }),
    ),
    true,
  );
  assert.equal(
    sameIssue(
      unknown,
      session("guessed_tool:other>find_customer", "guessed_tool", ["find_customer"], {
        requested: "other",
      }),
    ),
    false,
  );
  // Searches that end without a call are about no one tool.
  assert.equal(
    sameIssue(
      issue({ id: "i-search", kind: "abandoned_search", toolIds: [] }),
      session("search_run:search", "search_run", []),
    ),
    true,
  );
  // A task's issue is about the task, and a pair's about the pair: neither is one tool's.
  assert.equal(
    sameIssue(
      issue({ id: "i-task", kind: "self_correcting", toolIds: ["flaky_api"], taskId: "wf-1" }),
      session("retry_while_failing:flaky_api|k", "retry_while_failing", ["flaky_api"]),
    ),
    false,
  );
  assert.equal(
    sameIssue(
      issue({ id: "i-chain", kind: "sequence_chain", toolIds: ["a", "b"] }),
      session("call_circle:a>b", "call_circle", ["a", "b"]),
    ),
    false,
  );
});

test("a tool chain of Agent health is told by two chained calls of the same pair, in either order", () => {
  const chain = issue({
    id: "chain",
    kind: "sequence_chain",
    toolIds: ["find_task", "assign_task"],
  });
  const chained = (toolIds: string[]) =>
    session(`chained_calls:${toolIds.join(">")}`, "chained_calls", toolIds);
  assert.equal(sameIssue(chain, chained(["find_task", "assign_task"])), true);
  assert.equal(sameIssue(chain, chained(["assign_task", "find_task"])), true);
  assert.equal(sameIssue(chain, chained(["find_task", "close_task"])), false);
  // Another kind about one of the tools is not the chain.
  assert.equal(sameIssue(chain, session("slow_call:find_task", "slow_call", ["find_task"])), false);
  const { rows, matched } = healthIssueRows("p", [chain], [chained(["find_task", "assign_task"])]);
  assert.deepEqual(rows, []);
  assert.deepEqual(
    matched["chained_calls:find_task>assign_task"]?.map((one) => one.signalId),
    ["chain"],
  );
  // Without the session issue the chain is a row of its own, as before.
  assert.equal(healthIssueRows("p", [chain], []).rows.length, 1);
});

test("the rows: what no session issue tells, in its group, opening on Agent health; a match is named on its session issue", () => {
  const issues = [
    issue({
      id: "i-loop",
      kind: "error_loop",
      toolIds: ["flaky_api"],
      title: "Retries after errors",
      n: 14,
    }),
    issue({
      id: "i-magnet",
      kind: "magnet",
      toolIds: ["search_all"],
      title: "Wrong tool keeps showing up",
      claim: "search_all is shown and not picked.",
      cost: "It takes a place in 41% of lists.",
      n: 509,
    }),
    issue({
      id: "i-chain",
      kind: "sequence_chain",
      toolIds: ["a", "b"],
      title: "Two calls that always go together",
    }),
    issue({
      id: "i-fragmented",
      kind: "fragmented_intents",
      toolIds: [],
      title: "One intent split in two",
    }),
    issue({
      id: "i-new",
      kind: "a_kind_from_a_newer_build",
      toolIds: ["x"],
      title: "Something new",
    }),
  ];
  const { rows, matched } = healthIssueRows("p1", issues, [
    session("error_group:flaky_api|k", "error_group", ["flaky_api"]),
    session("slow_call:flaky_api", "slow_call", ["flaky_api"]),
  ]);
  assert.deepEqual(
    rows.map((row) => [row.id, row.group, row.times]),
    [
      ["health:i-magnet", "tools", 509],
      ["health:i-chain", "repeated_work", issues[2]!.n],
    ],
  );
  assert.deepEqual(rows[0], {
    id: "health:i-magnet",
    signalId: "i-magnet",
    kind: "magnet",
    title: "Wrong tool keeps showing up",
    group: "tools",
    claim: "search_all is shown and not picked.",
    cost: "It takes a place in 41% of lists.",
    times: 509,
    toolIds: ["search_all"],
    href: "/project/p1/health#signal-i-magnet",
  });
  // The loop is the error the sessions already show: one row, and its Panel names Agent health's issue.
  assert.deepEqual(matched, {
    "error_group:flaky_api|k": [
      {
        signalId: "i-loop",
        title: "Retries after errors",
        href: "/project/p1/health#signal-i-loop",
      },
    ],
  });
  assert.deepEqual(healthGroupCounts(rows), { tools: 1, repeated_work: 1 });
  // With no session issue listed, every issue with a group is a row.
  assert.deepEqual(
    healthIssueRows("p1", issues, []).rows.map((row) => row.signalId),
    ["i-loop", "i-magnet", "i-chain"],
  );
});
