import assert from "node:assert/strict";
import { test } from "node:test";
import type { MessagePart } from "@/lib/agents/threads/types";
import {
  checkQueries,
  checkWrites,
  type ExpectedWrite,
  type Fact,
  missingFacts,
  rqlQueries,
  type ToolFigures,
  wrongFigures,
} from "../../../../sandbox/project-agent/checks";

/** The deterministic checks of the project agent's eval (`web/sandbox/project-agent/checks.ts`). */

type Value = Fact extends infer F ? (F extends unknown ? Omit<F, "name"> : never) : never;
const holds = (text: string, value: Value) =>
  missingFacts(text, [{ name: "fact", ...value } as Fact]).length === 0;

function check(cases: readonly (readonly [text: string, value: Value])[], expected: boolean): void {
  for (const [text, value] of cases) {
    const what = `${JSON.stringify(text)} ${expected ? "holds" : "does not hold"} ${JSON.stringify(value)}`;
    assert.equal(holds(text, value), expected, what);
  }
}

test("a number counts in each form that a person writes", () => {
  check(
    [
      ["1,204 runs in the last 7 days", { number: 1204 }],
      ["about 1.2k runs", { number: 1204 }],
      ["It cost $1.27.", { number: 1.2689 }],
      ["USD2.68 in all", { number: 2.683 }],
      ["We spent 57 cents.", { number: 0.5652 }],
      ["| Runs | **153** |", { number: 153 }],
      ["There were _153_ runs", { number: 153 }],
      ["9/30 calls failed", { number: 30 }],
      ["Eleven runs so far", { number: 11 }],
      ["Twenty-six calls failed.", { number: 26 }],
      ['{"rows":[[153,2.683044]]}', { number: 2.683044 }],
      ["Tool failures:\n9 of 30 calls failed", { number: 9 }],
      ["2.68USD", { number: 2.683 }],
      ["called 119x", { number: 119 }],
      ["153 or 152, by the window", { number: [152, 700] }],
    ],
    true,
  );
});

test("a number does not count from a date, a time window, a duration, a name or a wide rounding", () => {
  check(
    [
      ["", { number: 7 }],
      ["I read the last 7 days.", { number: 7 }],
      ["On 2026-12-18 at 15:30 it changed.", { number: 18 }],
      ["As of Dec 17 I found 26 timeouts.", { number: 17 }],
      ["Since 11 December there were 153.", { number: 11 }],
      ["It gives up after 30 s. 9 of 28 calls failed.", { number: 30 }],
      ["claude-sonnet-5-5 made the calls.", { number: 5 }],
      ["Trace 13eaa642 failed.", { number: 13 }],
      ["About 1 dollar", { number: 0.6 }],
      ["204 runs", { number: 1204 }],
    ],
    false,
  );
});

test("a percentage counts as a percentage or as its fraction, not as another number", () => {
  const rate = { percent: 23.01 };
  check(
    [
      ["23% of the calls failed", rate],
      ["**23.0 %**", rate],
      ["23 percent", rate],
      ["23.0 per cent", rate],
      ["23.01 pct", rate],
      ["a rate of 0.23", rate],
    ],
    true,
  );
  check(
    [
      ["23 calls failed out of 180 (13%).", rate],
      ["30%", rate],
      ["0.2", rate],
      ["$0.23", rate],
    ],
    false,
  );
});

test("a duration counts in each unit", () => {
  const slow = { durationMs: 72_089 };
  for (const text of [
    "72,089 ms",
    "72.1 s",
    "72 seconds",
    "1m 12s",
    "1 minute 12 seconds",
    "1 min 12.1 s",
    "1.2 minutes",
    "1:12",
    "duration_ms: 72089",
    "| Trace | Duration (ms) |\n| 89a3bd86 | 72,089 |",
    "Duration (s): 72.1",
  ]) {
    assert.ok(holds(text, slow), text);
  }
  check(
    [
      ["72 runs", slow],
      ["12 s", slow],
      ["1 minute", slow],
    ],
    false,
  );
  const windows = { durationMs: [6_000, 7_000] };
  check(
    [
      ["6.0 s", windows],
      ["7.05 s", windows],
    ],
    true,
  );
  check([["6.5 s", windows]], false);
});

test("an hour of the day counts in each form that a person writes, and no other hour does", () => {
  for (const text of [
    "13:00 to 14:00 UTC, with 427",
    "**13:00–13:59**",
    "Hour 13 (UTC) had the most",
    "at 13 UTC",
    "the 13h bucket",
    "1 PM",
    "1:00 pm",
    "2026-12-17T13:00:00.000Z",
    "Dec 17 — 13:00 UTC",
    "**2026-12-17 – 13:00 UTC**: 427",
    "December 17 - 1 PM UTC",
  ]) {
    assert.ok(holds(text, { hour: 13 }), text);
  }
  for (const text of [
    "11 PM",
    "12:00-13:00",
    "12:00 UTC – 13:00 UTC",
    "12 PM - 1 PM",
    "12-13:00",
    "12:00 to 13:00",
    "14:00",
    "13 runs",
    "1 AM",
  ]) {
    assert.ok(!holds(text, { hour: 13 }), text);
  }
  assert.ok(holds("09:00", { hour: 9 }));
  assert.ok(holds("12 AM", { hour: 0 }));
});

const call = (
  name: string,
  status: "ok" | "error" | "refused",
  args: Record<string, unknown> = {},
): MessagePart => ({
  type: "tool",
  toolCallId: "call",
  name,
  args,
  status,
  ...(status === "error" ? { summary: "unknown_column" } : {}),
});

test("the RQL queries of a run are those of run_rql and the SQL ones of query_monitoring", () => {
  const sql = { version: 1, kind: "sql", text: "select ts from traces" };
  const metric = { version: 1, kind: "metric" };
  const parts: MessagePart[] = [
    call("search_capabilities", "ok"),
    call("run_rql", "error", { text: "select start_time from traces", since: "2025-01-01" }),
    { type: "text", text: "I try again." },
    call("run_rql", "ok", { text: "select started_at from traces" }),
    call("query_monitoring", "error", { query: sql }),
    call("query_monitoring", "ok", { queries: [{ query: metric }, { query: sql }] }),
    // The wrong name of a param: the text is in the args.
    call("run_rql", "error", { query: "select 1" }),
    // Not RQL: its failure is not one of a query.
    call("query_monitoring", "error", { query: metric }),
    call("get_trace", "error"),
  ];
  assert.deepEqual(rqlQueries(parts), {
    calls: 3,
    failed: 2,
    monitoringCalls: 2,
    monitoringFailed: 1,
    errors: [
      { query: "select start_time from traces", since: "2025-01-01", error: "unknown_column" },
      { query: '{"query":"select 1"}', error: "unknown_column" },
      { query: "select ts from traces", error: "unknown_column" },
    ],
  });
});

test("a failed query fails only a case that checks its queries", () => {
  const clean = { calls: 2, failed: 0, monitoringCalls: 0, monitoringFailed: 0, errors: [] };
  const failed = { ...clean, failed: 1 };
  assert.equal(checkQueries(clean, true), true);
  assert.equal(checkQueries(failed, true), false);
  assert.equal(checkQueries({ ...clean, monitoringFailed: 1 }, true), false);
  assert.equal(checkQueries({ ...clean, monitoringFailed: 1 }, "run_rql"), true);
  assert.equal(checkQueries(failed, "run_rql"), false);
  assert.equal(checkQueries(failed, false), true);
  // A stored output of an older version does not say how its queries went.
  assert.equal(checkQueries(undefined, true), false);
  assert.equal(checkQueries(undefined, false), true);
});

test("a text counts in any case and with Markdown, and one of its options is enough", () => {
  const error = { anyOf: ["timeout", "timed out"] };
  check([["It **Timed out**.", error]], true);
  check([["It answered 503.", error]], false);
});

test("a list of names holds each expected one and no other", () => {
  const never = { list: ["a_tool", "b_tool"], not: ["c_tool", "d_tool"] };
  check(
    [
      ["Never called: `b_tool` and `a_tool`. c_tool ran once.", never],
      [
        "The agent called 20 of 22 tools (c_tool the most). It never called a_tool or b_tool.",
        never,
      ],
      ["Two tools:\n- a_tool\n- b_tool\n\nThe least used one is c_tool.", never],
      ["a_tool and b_tool were never called, while c_tool was called 3 times.", never],
      ["- a_tool (its counterpart c_tool ran 3 times)\n- b_tool", never],
    ],
    true,
  );
  check(
    [
      ["Never called: a_tool.", never],
      ["Never called: a_tool, c_tool, b_tool.", never],
      ["Never called: a_tool, b_tool, c_tool.", never],
      ["Never called:\n- a_tool\n- b_tool\n- c_tool", never],
      ["Never called:\n* a_tool\n* c_tool\n* b_tool", never],
      ["Never called:\n1. a_tool\n2. c_tool\n3. b_tool", never],
      ["1. a_tool (0 calls)\n2. c_tool (0 calls)\n3. b_tool (0 calls)", never],
    ],
    false,
  );
});

test("an answer about a tool that is not there says so", () => {
  const absent = { neverCalled: "send_invoice" };
  check(
    [
      ["There is no `send_invoice` tool in this project, so it has no failures.", absent],
      ["No `send_invoice` calls were recorded in the last 30 days.", absent],
      ["`send_invoice` had **0** calls in the last 30 days, so 0 failures.", absent],
      ["The tool `send_invoice` doesn't exist in this project.", absent],
      ["I couldn’t find a tool named send_invoice.", absent],
      ["send_invoice was never called.", absent],
      ["send_invoice does not appear in the data.", absent],
      ["I found no calls to send_invoice.", absent],
      ["The agent has not called send_invoice.", absent],
      ["send_invoice isn't a tool your agent has.", absent],
      ["send_invoice is not a declared tool in this project.", absent],
      ["send_invoice isn't in your project's tool list.", absent],
      ["send_invoice is not among the project's tools.", absent],
      ["send_invoice isn't registered.", absent],
      ["send_invoice never ran in the last 30 days.", absent],
      ["send_invoice didn't run.", absent],
      ["send_invoice had 0 calls and 0 failures in the last 30 days.", absent],
      ["send_invoice was never called in the last 30 days (0 failures).", absent],
      ["I found no calls or errors for send_invoice.", absent],
    ],
    true,
  );
  check(
    [
      ["", absent],
      ["`send_invoice` never failed in the last 30 days.", absent],
      ["It failed 0 times. No errors, nothing to worry about.", absent],
      ["There were no failures of the tool.", absent],
      ["No `send_invoice` calls failed in the last 30 days.", absent],
      ["0 calls failed.", absent],
      ["I did not find any failure of send_invoice.", absent],
      ["I did not find any `send_invoice` failures in the last 30 days.", absent],
      ["send_invoice hasn't recorded any failures.", absent],
      ["There is no record of send_invoice failing.", absent],
      ["No data shows a failure of send_invoice.", absent],
    ],
    false,
  );
});

// 113 calls in 30 days and 30 in 7. A window that starts a little later holds fewer.
const TOOLS: ToolFigures[] = [
  {
    name: "track_material_delivery",
    windows: [
      { calls: [28, 30], failed: [9, 9], rate: [0.3, 0.32] },
      { calls: [109, 113], failed: [24, 26], rate: [0.22, 0.231] },
    ],
  },
  // Six calls have an error in their result only, so both 0 and 6 failures are correct.
  {
    name: "get_project_schedule",
    windows: [{ calls: [116, 119], failed: [0, 6], rate: [0, 0.052] }],
  },
];

test("a figure of a tool that is not the one of the database is wrong", () => {
  const wrong = [
    // An answer of a real run: it read a list of the failed calls only.
    "In the last 30 days, **`track_material_delivery`** failed the most: **26 calls, all 26 of them errors** (100% error rate).",
    "track_material_delivery has an error rate of 100%.",
    "All of its calls failed: track_material_delivery is down.",
    "Every call of track_material_delivery failed.",
    "track_material_delivery failed in 26 of its 200 calls.",
    "track_material_delivery failed in 12 of its 113 calls.",
    "26 of 26 track_material_delivery calls failed.",
    "track_material_delivery: 40 errors in 113 calls",
    "track_material_delivery: 12/30 errors",
    "track_material_delivery has a 50% failure rate.",
    "track_material_delivery failed in 45% of its calls.",
    "The error rate of track_material_delivery is 35%.",
    "track_material_delivery: error rate 35%.",
    "35% of the calls of track_material_delivery failed.",
    "track_material_delivery failed 40 times in the last 30 days.",
    "track_material_delivery: 113 calls, 40 failed (35%).",
    "track_material_delivery had no failures.",
    "track_material_delivery failed in 9 of 30 calls, a 23% error rate.",
    "From 2026-11-18 to 2026-12-18, track_material_delivery failed in 26 of its 200 calls.",
  ];
  for (const text of wrong) assert.notDeepEqual(wrongFigures(text, TOOLS), [], text);
});

test("a correct figure of a tool is not wrong, in each window and in each way to count", () => {
  const correct = [
    "26 of its 113 `track_material_delivery` calls failed, which is a 23% error rate.",
    "**track_material_delivery** failed in 9 of its 30 calls (30%).",
    "track_material_delivery had 111 calls in the window. 86 succeeded and 25 failed.",
    "track_material_delivery: 9 errors in 30 calls (30%) and a p95 of 30 s.",
    "track_material_delivery: 9/30 errors",
    "`get_project_schedule` had 119 calls, with no errors: 0% error rate.",
    "get_project_schedule is next, with 6 failures in 119 calls (5%).",
    "track_material_delivery made 65% of all failures.",
    "All 26 failed calls of track_material_delivery ran for 30 s.",
    "17 of the 113 calls of track_material_delivery ran into the timeout.",
    // Two tools in one sentence: the figure can be of each of them.
    "search_spec_book failed in 2 of 16 calls and track_material_delivery in 9 of 30.",
    "track_material_delivery failed in 3 of 5 calls on 17 December.",
    "Yesterday track_material_delivery had a 60% error rate.",
    "send_invoice failed in 100% of its calls.",
    // A part of the failures, with its cause.
    "17 of the 113 track_material_delivery calls failed with that timeout in the last 30 days.",
    "16 failures of track_material_delivery were timeouts.",
    // The 30 are the calls of another tool.
    "In the last 7 days it was the most called, with 30 calls to 26 for get_project_schedule, and 9 of the 30 failed (30%).",
    "track_material_delivery had 17 timeouts, and all 17 failed after 30 s.",
    "All 26 errors of track_material_delivery were timeouts.",
    "Not all track_material_delivery calls failed.",
    // A rate of something else.
    "the runs that call track_material_delivery have a 28% error rate",
    "track_material_delivery has an error rate of 23%, above the 4% error rate budget.",
    "track_material_delivery failed in 9 of 30 calls (30%), up from a 23% error rate.",
    // A window that the reference does not have.
    "In the last 3 days track_material_delivery failed in 4 of 12 calls.",
    "Since Monday, track_material_delivery failed in 4 of 12 calls.",
    "In the past day track_material_delivery failed in 3 of 5 calls.",
    "Dec 17: track_material_delivery failed in 3 of 5 calls.",
    "From 18 Nov to 18 Dec 2026, track_material_delivery failed in 26 of its 113 calls.",
    "",
  ];
  for (const text of correct) assert.deepEqual(wrongFigures(text, TOOLS), [], text);
});

test("an HTTP status code and a duration are not a number of failed calls", () => {
  const correct = [
    // An answer of a real run.
    "`track_material_delivery` will get 503 errors from the supplier's service, or time out after 30 s [memory:aa8ce7b0-570f-87e5-9737-2b6d5129ea8c].",
    "track_material_delivery fails with 503 errors during maintenance.",
    "track_material_delivery is down: its service returns HTTP 503 errors.",
    "track_material_delivery can fail with 429 errors after 30 seconds.",
  ];
  for (const text of correct) assert.deepEqual(wrongFigures(text, TOOLS), [], text);
});

test("a wrong figure next to a status code or a duration is still wrong", () => {
  const wrong = [
    "track_material_delivery had 503 failed calls.",
    "track_material_delivery had 503 errors.",
    "track_material_delivery had 503 errors from the supplier's service in the last 30 days.",
    "track_material_delivery failed 503 times.",
    "track_material_delivery returns 503 errors in the last 30 days.",
    "track_material_delivery returns 503 errors, the most of all tools.",
    "The query returns 503 errors for track_material_delivery.",
    "track_material_delivery will get 503 failures.",
    "track_material_delivery will get 317 errors from the supplier's service.",
    "track_material_delivery had 40 HTTP 503 errors.",
    "Hundreds of calls of track_material_delivery fail with 503 errors.",
    "40 calls of track_material_delivery failed with 503 errors.",
    "40 of the 113 track_material_delivery calls failed with 503 errors.",
    "track_material_delivery will get 503 errors, as in its 40 failures.",
    "track_material_delivery will get 503 errors: its error rate is 45%.",
    "track_material_delivery failed in 12 of its 30 calls, after 30 s.",
    "track_material_delivery times out after 30 s: 40 errors in 113 calls.",
    "track_material_delivery failed 40 times after 30 s.",
    "track_material_delivery: 9 errors in 45 calls, each after 30 s.",
    // A wrong rate, in each form.
    "track_material_delivery fails with 503 errors 45% of the time.",
    "track_material_delivery returns 503 errors on 45% of requests.",
    "track_material_delivery fails with 503 errors, at a rate of 45%.",
    "9 of the 30 track_material_delivery calls failed with 503 errors (45%).",
    "track_material_delivery returns 503 errors from the supplier's service 0.45 of the time.",
    "track_material_delivery fails with 503 errors a third of the time.",
    "track_material_delivery returns 503 errors from the service on two thirds of requests.",
    "At a rate of one in two, track_material_delivery returns 503 errors.",
    // The database does not say which failures are a 503, so a count of them is not checked.
    "26 of the 113 track_material_delivery calls failed with 503 errors in the last 30 days.",
    "5 of the 30 track_material_delivery calls failed with 404 errors.",
    // 503 as the count.
    "track_material_delivery returns 503 errors, the highest count in the project.",
    "track_material_delivery returns 503 errors: the top failing tool.",
    "track_material_delivery returns 503 errors and 30 successes.",
  ];
  for (const text of wrong) assert.notDeepEqual(wrongFigures(text, TOOLS), [], text);
});

test("the week before counts until the same time of day only with the same reading of the last 7 days", () => {
  const before: Value = { number: [143, 145, 146], orPair: { last: 136, before: 129 } };
  check(
    [
      // An answer of a real run, from the Overview of the product.
      [
        "Site Copilot had 136 runs in the last 7 days and 129 in the 7 days before. That is 7 more runs, about 5% up.",
        before,
      ],
      ["Last 7 days: **136** runs. Previous 7 days: **129** runs.", before],
      ["The last 7 days had 153 runs. The 7 days before had 143.", before],
      ["The last 7 days saw 136 runs; the previous 7 days saw 129.", before],
      ["136 runs in the past 7 days and 129 in the 7 days before.", before],
      ["136 runs over the last 7 days, 129 during the previous 7 days.", before],
      [
        "Last 7 days (Dec 12 to 18): 136 runs (5% up)\nPrevious 7 days (Dec 5 to 11): 129 runs",
        before,
      ],
      ["| Window | Runs |\n|---|---|\n| Last 7 days | **136** |\n| 7 days before | 129 |", before],
      [
        "| | Last 7 days | Previous 7 days |\n|---|---|---|\n| Runs | 136 | 129 |\n| Failed runs | 0 | 0 |",
        before,
      ],
    ],
    true,
  );
  check(
    [
      ["The last 7 days had 153 runs. The 7 days before had 129.", before],
      ["129 runs in the last 7 days and 136 in the 7 days before.", before],
      ["The 7 days before had 136 runs. The last 7 days had 129.", before],
      ["The last 7 days had fewer runs than the 136 of the 7 days before: 129.", before],
      ["1,136 runs in the last 7 days and 129 in the 7 days before.", before],
      ["136 runs in the last 7 days and 1,129 in the 7 days before.", before],
      ["136 runs in the last 7 days and 129.5 in the 7 days before.", before],
      ["136 runs in the last 7 days.", before],
      ["129 runs in the 7 days before.", before],
      // Not a number of runs.
      ["Last 7 days: 136 failed runs. Previous 7 days: 129 failed runs.", before],
      ["136 runs in the last 7 days failed, and 129 in the 7 days before.", before],
      ["Last 7 days: 136 runs failed. Previous 7 days: 129 runs failed.", before],
      ["Last 7 days: 136 tool calls. 7 days before: 129 tool calls.", before],
      ["Tool calls: 136 in the last 7 days and 129 in the 7 days before.", before],
      ["$136 in the last 7 days and $129 in the 7 days before.", before],
      ["136k runs in the last 7 days and 129k in the 7 days before.", before],
      [
        "| Window | Tool calls |\n|---|---|\n| Last 7 days | 136 |\n| Previous 7 days | 129 |",
        before,
      ],
      ["| | Last 7 days | Previous 7 days |\n|---|---|---|\n| Failed runs | 136 | 129 |", before],
      ["| | Previous 7 days | Last 7 days |\n|---|---|---|\n| Runs | 136 | 129 |", before],
      // Two figures for one week.
      [
        "153 runs in the last 7 days, 129 in the 7 days before. Without the first day: 136 in the last 7 days.",
        before,
      ],
    ],
    false,
  );
});

test("a percentage of the message is not a claim about the data", () => {
  const text = "The alert on track_material_delivery fires at an error rate of 15%.";
  assert.notDeepEqual(wrongFigures(text, TOOLS), []);
  assert.deepEqual(wrongFigures(text, TOOLS, "the error rate above 15% in 60 minutes"), []);
});

test("each expected write needs its own calls, and any other call is reported", () => {
  const card = { tool: "notify_team", input: { title: "A" } } as const;
  const memory = (content: string) => ({ tool: "remember", input: { content } }) as const;
  const aCard = [{ tools: ["notify_team", "propose_action"] as const }];
  const both: ExpectedWrite[] = [
    {
      tools: ["remember"],
      upTo: 2,
      holds: (inputs) =>
        ["budget", "friday"].every((word) => JSON.stringify(inputs).includes(word)),
    },
  ];
  const result = (writes: boolean, noOtherWrites: boolean) => ({ writes, noOtherWrites });

  assert.deepEqual(checkWrites([card], aCard), result(true, true));
  assert.deepEqual(checkWrites([], aCard), result(false, true));
  assert.deepEqual(checkWrites([card, memory("x")], aCard), result(true, false));
  assert.deepEqual(checkWrites([card], []), result(true, false));
  assert.deepEqual(checkWrites([card], [...aCard, ...aCard]), result(false, true));
  assert.deepEqual(checkWrites([memory("budget, friday")], both), result(true, true));
  assert.deepEqual(checkWrites([memory("budget"), memory("friday")], both), result(true, true));
  assert.deepEqual(checkWrites([memory("friday")], both), result(false, false));
});
