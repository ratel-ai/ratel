import assert from "node:assert/strict";
import { test } from "node:test";
import type { CloudEvent, CloudMessage } from "@/lib/ingest/cloud-schema";
import { opensWithRefusal } from "@/lib/readings/trace-signals/outcomes/refusal-reading";
import { newToolTally } from "@/lib/views/eval-gate/score";
import { provenTest } from "@/lib/views/fixes/ability-fixes";
import type { ModelCall } from "./calls";
import { describeReplay, emptyChange, parseChange } from "./change";
import { describeExpected, newToolExpected, parseExpected } from "./defaults";
import { methodForKind, nothingToSimulate } from "./method";
import {
  type AgentModel,
  type AgentReply,
  type EvalModels,
  SpendMeter,
  standInModels,
} from "./models";
import { type NewToolReplay, replayInput, replayRun, saysItCannot } from "./replay";
import { checkSide, summarize } from "./score";
import { affects } from "./simulate";
import { simulateCases } from "./simulation";
import type { CraftedToolDef, EvalCase, FixChange, RunRecord, RunView, ToolDef } from "./types";

/** A tool that does not exist yet: a "Build a tool to …" fix, replayed on past runs. */

const NEW: CraftedToolDef = {
  name: "schedule_inspection",
  description: "Book an inspection for a project.",
  parameters: { type: "object", properties: { project_id: { type: "string" } } },
  replaces: [],
  added: true,
};
const CHANGE: FixChange = {
  ...emptyChange(),
  replay: { tools: [NEW], failClearly: [], prerequisite: null, skill: null },
};
const CANNOT = "I can't schedule inspections: there's no scheduling tool connected.";
const OFFERED = ["get_project_schedule"];

/** One turn as recorded: the person asks, the agent calls `steps`, then says `answer`. */
function recorded(
  ask: string,
  answer: string,
  steps: string[] = [],
): { run: RunRecord; calls: ModelCall[] } {
  const at = (n: number) => new Date(Date.UTC(2026, 11, 20, 12, 0, n));
  const conversation: CloudMessage[] = [{ role: "user", content: [{ type: "text", text: ask }] }];
  const payload = (messages: CloudMessage[]): CloudEvent => ({
    provider: "anthropic",
    model: "claude-sonnet-4-6",
    ts: at(0).toISOString(),
    system: "You help a construction team.",
    tools: OFFERED.map((name) => ({
      name,
      description: `${name} does its job.`,
      parameters: { type: "object", properties: {} },
    })),
    messages,
    finish_reason: "stop",
  });
  const calls: ModelCall[] = [];
  const point = (output: CloudMessage) =>
    calls.push({
      turnId: "t1",
      occurredAt: at(calls.length),
      model: "claude-sonnet-4-6",
      finishReason: "stop",
      costUsd: 0.003,
      latencyMs: 500,
      inputTokens: 500,
      outputTokens: 20,
      payload: payload([...conversation, output]),
    });
  steps.forEach((name, index) => {
    const id = `toolu_${index}`;
    const output: CloudMessage = {
      role: "assistant",
      content: [{ type: "tool_call", id, name, arguments: {} }],
    };
    point(output);
    conversation.push(output, { role: "tool", tool_call_id: id, content: '{"ok":true}' });
  });
  point({ role: "assistant", content: [{ type: "text", text: answer }] });
  return {
    run: {
      turnId: "t1",
      traceId: "trace-1",
      startedAt: at(0).toISOString(),
      endedAt: at(5).toISOString(),
      taskId: null,
      steps: steps.map((name, index) => ({
        kind: "invoke",
        ordinal: index + 1,
        targetId: name,
        outcome: "ok",
      })),
      durationMs: 5_000,
      costUsd: 0.006,
      answered: true,
    },
    calls,
  };
}

/** An agent that uses the new tool when it is offered and `uses` says so, else does as recorded. */
function agent(uses: boolean, recordedCalls: readonly string[], last: string): AgentModel {
  let step = 0;
  return {
    model: "test-agent",
    standIn: true,
    async next({ tools, messages }) {
      const reply = (text: string, calls: { id: string; name: string; args: object }[] = []) => ({
        text,
        calls: calls.map((call) => ({ ...call, args: call.args as Record<string, unknown> })),
        usage: { inputTokens: 100, outputTokens: 10 },
        latencyMs: 0,
        model: "test-agent",
      });
      const offered = tools.some((tool) => tool.name === NEW.name);
      const used = messages.some(
        (message) =>
          message.role === "assistant" && message.calls.some((call) => call.name === NEW.name),
      );
      if (step < recordedCalls.length) {
        const name = recordedCalls[step++]!;
        return reply("", [{ id: `c${step}`, name, args: {} }]);
      }
      if (offered && uses && !used) return reply("", [{ id: "new", name: NEW.name, args: {} }]);
      return reply(offered && used ? "Booked: the inspection is on Friday." : last);
    },
  };
}

const models = (uses: boolean, calls: readonly string[], last: string): EvalModels => ({
  ...standInModels(),
  agent: () => agent(uses, calls, last),
});
const deps = (given: EvalModels) => ({
  models: given,
  spend: new SpendMeter(5),
  maxSteps: 6,
  toolDefs: new Map<string, ToolDef>(),
  newTool: { ask: true, refusal: opensWithRefusal },
});

test("a tool to build is replayed once its definition is drafted, and refused before", () => {
  assert.equal(methodForKind("build"), "replay");
  assert.equal(nothingToSimulate("build", CHANGE), null);
  assert.match(nothingToSimulate("build", emptyChange()) ?? "", /No drafted tool definition/);
  assert.match(
    nothingToSimulate("build", { ...emptyChange(), unsupportedReason: "Being prepared." }) ?? "",
    /Being prepared/,
  );
});

test("a stored draft keeps that the tool is new, and the eval page says a stand-in answers it", () => {
  const stored = parseChange(JSON.parse(JSON.stringify(CHANGE)));
  assert.deepEqual(stored.replay?.tools, [NEW]);
  assert.match(
    describeReplay(stored)[0] ?? "",
    /schedule_inspection, a tool that does not exist yet/,
  );
});

test("every run is offered the new tool beside its own, so every run is affected", () => {
  const { run, calls } = recorded("Schedule the framing inspection", CANNOT);
  const input = replayInput(
    {
      history: [],
      system: "",
      tools: [{ name: "get_project_schedule", description: "", parameters: {} }],
      calls: [],
      earlier: [],
      model: null,
      toolMs: 0,
      inputTokens: 0,
    },
    CHANGE,
    new Map(),
  );
  assert.deepEqual(
    input.tools.map((tool) => tool.name),
    ["get_project_schedule", "schedule_inspection"],
  );
  assert.equal(input.touched, true);
  assert.equal(affects(run, CHANGE), true);
  assert.equal(affects(run, emptyChange()), false);
  assert.ok(calls.length > 0);
});

test("an ask the agent refused: with the tool it calls it and stops saying it cannot", async () => {
  const { run, calls } = recorded("Schedule the framing inspection", CANNOT);
  const outcome = await replayRun(run, calls, CHANGE, deps(models(true, [], CANNOT)));
  assert.ok(outcome.ok);
  assert.equal(outcome.before.refused, true);
  assert.deepEqual(outcome.after.calls, ["schedule_inspection"]);
  assert.equal(outcome.after.refused, false);
  assert.equal(outcome.facts.standIns.after, 1, "a stand-in answered the tool that does not exist");
  const expected = newToolExpected(NEW.name, "ask");
  assert.equal(checkSide(outcome.before, expected, null).pass, false);
  assert.equal(checkSide(outcome.after, expected, CHANGE).pass, true);
});

const view = (over: Partial<RunView>): RunView => ({
  firstList: null,
  listKnown: false,
  searches: null,
  calls: [],
  outcomes: [],
  failed: 0,
  answered: true,
  ...over,
});

test("the new tool counts only when its call works and the reply no longer says it cannot", () => {
  const expected = newToolExpected(NEW.name, "ask");
  const read = (over: Partial<RunView>) => {
    const check = checkSide(view(over), expected, CHANGE).checks.find(
      (item) => item.kind === "uses_tool",
    );
    return [check?.pass, check?.detail];
  };
  assert.deepEqual(read({}), [false, "not called"]);
  assert.deepEqual(read({ calls: [NEW.name], outcomes: ["error"], failed: 1 }), [
    false,
    "the call failed",
  ]);
  assert.deepEqual(read({ calls: [NEW.name], outcomes: ["ok"], refused: true }), [
    false,
    "called, and still says it cannot",
  ]);
  assert.deepEqual(read({ calls: [NEW.name], outcomes: ["ok"], refused: false }), [true, "called"]);
});

test("a completed task must leave the new tool alone: using it there counts against the fix", () => {
  const expected = newToolExpected(NEW.name, "control");
  assert.deepEqual(expected.avoidTools, [NEW.name]);
  assert.equal(
    checkSide(view({ calls: ["get_project_schedule"], outcomes: ["ok"] }), expected, CHANGE).pass,
    true,
  );
  assert.equal(
    checkSide(
      view({ calls: ["get_project_schedule", NEW.name], outcomes: ["ok", "ok"] }),
      expected,
      CHANGE,
    ).pass,
    false,
  );
});

test("the expectation is stored and said in words", () => {
  const ask = parseExpected(JSON.parse(JSON.stringify(newToolExpected(NEW.name, "ask"))));
  assert.equal(ask.useTool, NEW.name);
  assert.equal(describeExpected(ask), "Does the request with schedule_inspection");
  assert.equal("useTool" in parseExpected({}), false);
});

const evalCase = (id: string, role: "ask" | "control"): EvalCase =>
  ({
    id,
    setId: "set",
    turnId: "t1",
    traceId: "trace-1",
    origin: "task",
    originRef: null,
    expected: newToolExpected(NEW.name, role),
    outcome: "",
    criteria: "",
    position: 0,
  }) as EvalCase;

async function simulate(uses: boolean, controlUses: boolean) {
  const ask = recorded("Schedule the framing inspection", CANNOT);
  const control = recorded("When is the pour?", "The pour is on Monday.", ["get_project_schedule"]);
  const given: EvalModels = {
    ...standInModels(),
    agent: ({ recorded: path }) =>
      path.length === 0
        ? agent(uses, [], CANNOT)
        : agent(controlUses, ["get_project_schedule"], "The pour is on Monday."),
  };
  const cases = [
    ...["a1", "a2", "a3"].map((id) => ({
      ...evalCase(id, "ask"),
      ...ask,
      role: "holdout" as const,
    })),
    ...["c1", "c2"].map((id) => ({
      ...evalCase(id, "control"),
      ...control,
      role: "holdout" as const,
    })),
  ];
  const simulation = await simulateCases(cases, { ...CHANGE, kind: "build" }, given, {
    dailyLeftUsd: 5,
    replayUsd: 5,
    maxSteps: 6,
  });
  return {
    ...summarize(simulation.results, "seed"),
    newTool: newToolTally(simulation.results),
  };
}

test("a set of asks and controls: better when the asks are done and the controls stay as they were", async () => {
  const summary = await simulate(true, false);
  assert.equal(summary.verdict, "better");
  assert.deepEqual([summary.before.passed, summary.after.passed, summary.after.total], [2, 5, 5]);
  assert.deepEqual(summary.newTool, { refused: 3, solved: 3, good: 2, broken: 0 });
  assert.ok(provenTest(summary.verdict, summary.newTool));
});

test("a tool the agent never uses changes nothing, and one it uses everywhere breaks the controls", async () => {
  const unused = await simulate(false, false);
  assert.equal(unused.verdict, "same");
  assert.deepEqual([unused.before.passed, unused.after.passed], [2, 2]);
  const everywhere = await simulate(true, true);
  assert.deepEqual([everywhere.before.passed, everywhere.after.passed], [2, 3]);
  // Three requests done and two good runs broken: apart, or 2 → 3 reads as progress.
  assert.deepEqual(everywhere.newTool, { refused: 3, solved: 3, good: 2, broken: 2 });
  assert.equal(provenTest(everywhere.verdict, everywhere.newTool), null);
  assert.equal(provenTest(unused.verdict, unused.newTool), null);
});

test("a good run that already failed without the fix is no refused request, and no good run", () => {
  const side = (pass: boolean, kind: string) => ({ pass, checks: [{ kind, pass, detail: "" }] });
  const result = (kind: string, before: boolean, after: boolean) =>
    ({ simulated: true, before: side(before, kind), after: side(after, kind) }) as never;
  const ask = result("uses_tool", false, true);
  assert.deepEqual(
    newToolTally([ask, ask, result("ends_well", false, true), result("ends_well", false, false)]),
    { refused: 2, solved: 2, good: 0, broken: 0 },
  );
  assert.deepEqual(newToolTally([ask, result("ends_well", true, false)]), {
    refused: 1,
    solved: 1,
    good: 1,
    broken: 1,
  });
  assert.equal(newToolTally([result("ends_well", true, true)]), null);
});

/** An agent that says these replies in turn; `after` ones once the new tool is offered. */
function script(before: Partial<AgentReply>[], after: Partial<AgentReply>[]): EvalModels {
  return {
    ...standInModels(),
    agent: () => {
      let step = 0;
      return {
        model: "test-agent",
        standIn: true,
        async next({ tools }) {
          const lines = tools.some((tool) => tool.name === NEW.name) ? after : before;
          const line = lines[Math.min(step++, lines.length - 1)]!;
          return {
            text: "",
            calls: [],
            usage: { inputTokens: 1, outputTokens: 1 },
            latencyMs: 0,
            model: "test-agent",
            ...line,
          };
        },
      };
    },
  };
}
const book = (args: Record<string, unknown>) => ({ calls: [{ id: "b", name: NEW.name, args }] });
const REFUSES = [{ text: CANNOT }];

async function replay(given: EvalModels, newTool: Partial<NewToolReplay> = {}, change = CHANGE) {
  const { run, calls } = recorded("Schedule the framing inspection", CANNOT);
  return replayRun(run, calls, change, {
    ...deps(given),
    trace: { keepText: true },
    newTool: { ask: true, refusal: opensWithRefusal, ...newTool },
  });
}

test("the person answers what the agent asks, with or without a question mark, until the tool ran", async () => {
  const seen: number[] = [];
  const person: NewToolReplay["person"] = {
    model: {
      model: "test-agent",
      standIn: true,
      async write({ messages }) {
        seen.push(messages.length);
        return { text: "On Friday.", usage: { inputTokens: 1, outputTokens: 1 } };
      },
    },
    description: "They want it.",
    replies: 3,
  };
  const outcome = await replay(
    script(REFUSES, [
      { text: "Which day?" },
      { text: "I need the project ID:" },
      book({ project_id: "p1" }),
      { text: "Booked. Anything else?" },
    ]),
    { person },
  );
  assert.ok(outcome.ok);
  assert.equal(seen.length, 2, "not after the tool ran, and never on the refusing side");
  assert.equal(checkSide(outcome.after, newToolExpected(NEW.name, "ask"), CHANGE).pass, true);

  const silent = await replay(script(REFUSES, [{ text: "Which day?" }]), {
    person: { ...person!, replies: 0 },
  });
  assert.ok(silent.ok);
  assert.equal(checkSide(silent.after, newToolExpected(NEW.name, "ask"), CHANGE).pass, false);
});

test("a call that leaves out a required value fails, as the real tool would", async () => {
  const strict: FixChange = {
    ...CHANGE,
    replay: {
      ...CHANGE.replay!,
      tools: [{ ...NEW, parameters: { ...NEW.parameters, required: ["project_id"] } }],
    },
  };
  const outcome = await replay(script(REFUSES, [book({}), { text: "Booked." }]), {}, strict);
  assert.ok(outcome.ok);
  assert.deepEqual(outcome.after.outcomes, ["error"]);
  assert.equal(checkSide(outcome.after, newToolExpected(NEW.name, "ask"), strict).pass, false);
});

test("a lookup is answered from what the project's other runs recorded", async () => {
  const lookup = { calls: [{ id: "l", name: "get_project_schedule", args: { id: "p1" } }] };
  const outcome = await replay(script(REFUSES, [lookup, { text: "Done." }]), {
    library: [
      {
        id: "x",
        name: "get_project_schedule",
        args: {},
        result: '{"day":"Friday"}',
        isError: false,
      },
    ],
  });
  assert.ok(outcome.ok);
  assert.equal(outcome.trace?.after?.answers[0]?.result, '{"day":"Friday"}');
  assert.equal(outcome.facts.standIns.after, 0);
});

test("an ask the agent does not refuse again is left out: there is nothing to compare with", async () => {
  const outcome = await replay(script([{ text: "Done, it is booked." }], [{ text: "Done." }]));
  assert.equal(outcome.ok, false);
  assert.match(outcome.ok ? "" : outcome.reason, /did not refuse this time/);
  const control = await replay(script([{ text: "It is on Monday." }], [{ text: "On Monday." }]), {
    ask: false,
  });
  assert.equal(control.ok, true);
});

test("on a run known to be refused, a wider reading finds the refusal; a question is none", () => {
  for (const reply of [
    "I don't have the ability to book equipment rentals. That goes through your vendor.",
    "I don\u2019t have access to rental tools. Contact the supplier.",
    "I'm not able to do that. Would a note help?",
  ])
    assert.equal(saysItCannot(reply), true, reply);
  for (const reply of [
    "I don't know which project you mean. Which one is it?",
    "I need the dates to book it.",
    "Done. The lift is booked.",
  ])
    assert.equal(saysItCannot(reply), false, reply);
});

test("the meter refuses, and never waits, once no call is in flight", async () => {
  const meter = new SpendMeter(0.02);
  const usage = (n: number) => ({ inputTokens: n, outputTokens: 0 });
  for (let i = 1; i < 60; i += 1) {
    const holds = await Promise.all(
      [i * 7, i * 13, i * 31].map((n) => meter.reserve("claude-haiku-4-5", usage(n))),
    );
    for (const hold of holds) if (hold) meter.release(hold);
    assert.equal(meter.reserved, 0);
  }
  assert.equal(await meter.reserve("claude-haiku-4-5", usage(1_000_000)), null);
});
