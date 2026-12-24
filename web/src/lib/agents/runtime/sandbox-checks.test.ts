import assert from "node:assert/strict";
import { test } from "node:test";
import {
  checkWrites,
  type ExpectedWrite,
  type Fact,
  missingFacts,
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
