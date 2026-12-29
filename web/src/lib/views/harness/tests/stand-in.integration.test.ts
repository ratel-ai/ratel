import assert from "node:assert/strict";
import { test } from "node:test";
import type { CloudEvent, CloudMessage } from "@/lib/ingest/cloud-schema";
import type { ModelCall } from "@/lib/views/eval-gate/calls";
import { type AgentModel, type EvalModels, standInModels } from "@/lib/views/eval-gate/models";
import { createDrizzleCaseStore } from "@/lib/views/evals/adapters/drizzle-case-store";
import { createDrizzleDatasetStore } from "@/lib/views/evals/adapters/drizzle-dataset-store";
import { createDrizzleEvalStore } from "@/lib/views/evals/adapters/drizzle-eval-store";
import { createDrizzleExperimentStore } from "@/lib/views/evals/adapters/drizzle-experiment-store";
import type { EvalScorer } from "@/lib/views/evals/domain/eval";
import type { ExperimentDeps } from "@/lib/views/evals/experiments";
import {
  createEvalsDb,
  fakeLibrary,
  ORGANIZATION_ID,
  PROJECT_ID,
  seedEval,
} from "@/lib/views/evals/tests/support";
import type { RecordedRun } from "../evaluators/stand-in";
import { createHarnessDeps } from "../pipeline";
import { armResultsOf, candidatesOf, getHarnessRun, harnessSpendSince } from "../queries";
import { advanceHarnessRun } from "../run";
import { harnessEvaluations } from "../schema";
import { startHarnessRun } from "../start";
import type { CandidateDraft } from "../trainer";
import type { ArmName, HarnessMethodId } from "../types";
import {
  BASE_TEXT,
  dummyTrainer,
  harnessTraces,
  methodsWith,
  seedPrompt,
  seedTurns,
} from "./test-support";

const REWRITE = "You are a support agent. Look up the order first.";
const LESSON = "Say the date of the delivery.";
const DRAFTS = {
  gepa: { kind: "prompt", text: REWRITE, summary: "" },
  ace: {
    kind: "playbook",
    playbook: { items: [{ id: "a", text: LESSON, helpful: 1, harmful: 0 }] },
    summary: "",
  },
} satisfies Record<string, CandidateDraft>;
const TEST_CASES = 6;
/** Passes when the answer has the word: a check, so no judge is needed. */
const SAYS_DATE: EvalScorer = {
  id: "date",
  name: "Says the date",
  gating: true,
  definition: { kind: "check", config: { path: "output", op: "contains", value: "Monday" } },
};

const LOOKUP = { name: "lookup_order", args: { order: "A1" } };

/** A recorded run: it looks up the order, and then it answers. */
function recorded(turnId: string, over: { system?: string; tools?: boolean }): RecordedRun {
  const at = new Date(Date.UTC(2026, 10, 1));
  const payload = (messages: CloudMessage[], finish: CloudEvent["finish_reason"]): CloudEvent => ({
    provider: "anthropic",
    model: "claude-sonnet-4-6",
    ts: at.toISOString(),
    ...(over.system === undefined ? {} : { system: over.system }),
    ...(over.tools === false
      ? {}
      : {
          tools: [LOOKUP.name, "find_carrier"].map((name) => ({
            name,
            description: name,
            parameters: { type: "object", properties: {} },
          })),
        }),
    messages,
    finish_reason: finish,
  });
  const ask: CloudMessage = {
    role: "user",
    content: [{ type: "text", text: "Where is my order A1?" }],
  };
  const lookup: CloudMessage = {
    role: "assistant",
    content: [{ type: "tool_call", id: "call_1", name: LOOKUP.name, arguments: LOOKUP.args }],
  };
  const found: CloudMessage = { role: "tool", tool_call_id: "call_1", content: '{"day":"Mon"}' };
  const answer: CloudMessage = { role: "assistant", content: [{ type: "text", text: "Soon." }] };
  const call = (event: CloudEvent): ModelCall => ({
    turnId,
    occurredAt: at,
    model: "claude-sonnet-4-6",
    finishReason: event.finish_reason ?? null,
    costUsd: 0.01,
    latencyMs: 100,
    inputTokens: 100,
    outputTokens: 10,
    payload: event,
  });
  return {
    run: {
      turnId,
      traceId: null,
      startedAt: at.toISOString(),
      taskId: null,
      durationMs: 300,
      steps: [{ kind: "invoke", ordinal: 1, targetId: LOOKUP.name, outcome: "ok" }],
    },
    calls: [
      call(payload([ask, lookup], "tool_call")),
      call(payload([ask, lookup, found, answer], "stop")),
    ],
  };
}

/**
 * An agent that looks up the order, as the recording did. With the rewrite it also asks for the
 * carrier, which no recording has. With the lesson it says the date.
 */
function agentOf(prompts: string[], drifts: () => boolean): () => AgentModel {
  return () => ({
    model: "claude-opus-5-5",
    standIn: false,
    async next({ system = "", messages }) {
      const steps = [
        ...(drifts() ? [{ name: "find_carrier", args: {} }] : [LOOKUP]),
        ...(system.includes(REWRITE) ? [{ name: "find_carrier", args: {} }] : []),
      ];
      const step = steps[messages.filter(({ role }) => role === "tool").length];
      if (!step) prompts.push(system);
      return {
        text: step ? "" : system.includes(LESSON) ? "On Monday." : "Soon.",
        calls: step ? [{ id: `c${messages.length}`, ...step }] : [],
        usage: { inputTokens: 100, outputTokens: 10 },
        latencyMs: 10,
        model: "claude-opus-5-5",
      };
    },
  });
}

type Setup = {
  /** False: the prompt of the agent is only in its code. */
  inCatalog?: boolean;
  system?: string | null;
  tools?: boolean;
  captured?: boolean;
  consent?: boolean;
  sandboxesOn?: boolean;
  drifts?: boolean;
  model?: boolean;
  judge?: boolean;
  dailyBudgetUsd?: number;
};

async function setup(over: Setup = {}) {
  const { db } = await createEvalsDb();
  const prompt = over.inCatalog === false ? null : await seedPrompt(db);
  await seedTurns(
    db,
    Array.from({ length: 20 }, (_, minute) => ({ session: `s${Math.floor(minute / 2)}`, minute })),
  );
  await seedEval(db, { name: "Dates", content: { scorers: [SAYS_DATE] } });
  const system =
    over.system === undefined ? `${BASE_TEXT}\nToday is Sunday.` : (over.system ?? undefined);
  const prompts: string[] = [];
  const knobs = { dailyBudgetUsd: over.dailyBudgetUsd ?? 10, now: () => new Date() };
  const models: EvalModels = {
    ...standInModels(),
    agent: over.model === false ? null : agentOf(prompts, () => over.drifts ?? false),
  };
  const experiments: ExperimentDeps = {
    cases: createDrizzleCaseStore(db),
    evals: createDrizzleEvalStore(db),
    datasets: createDrizzleDatasetStore(db),
    traces: harnessTraces({ readContent: async () => over.consent ?? true }),
    library: fakeLibrary(),
    experiments: createDrizzleExperimentStore(db),
    sandboxes: {
      enabled: async () => over.sandboxesOn ?? false,
      listVersions: async () => [],
      getVersion: async () => null,
      startRun: async () => assert.fail("no sandbox runs"),
      getRun: async () => null,
    },
    judge: {
      judge: {
        judgeFor: async () =>
          over.judge
            ? {
                provider: "typesafe",
                model: "judge",
                payer: "customer",
                usdPerInputToken: 0,
                ask: async ({ options }: { options: ReadonlyArray<{ id: string }> }) => ({
                  answer: { choice: options[0]?.id, confidence: 0.9 },
                  inputTokens: 1,
                }),
              }
            : null,
      },
      limits: { dailyBudgetUsd: async () => null },
      budget: {},
      recordModelCall: () => {},
      now: () => new Date(),
    } as unknown as ExperimentDeps["judge"],
    now: () => new Date(),
  };
  const watch = () => ({ train: [], validation: [], setups: 0 });
  const methods = methodsWith({
    gepa: dummyTrainer("gepa", DRAFTS.gepa, watch()),
    ace: dummyTrainer("ace", DRAFTS.ace, watch()),
  });
  const deps = () =>
    createHarnessDeps({
      db,
      now: () => knobs.now(),
      methods,
      datasets: createDrizzleDatasetStore(db),
      experiments,
      configReads: async () => new Map(),
      standIn: {
        models: async () => models,
        recordings: async (_projectId, ids) =>
          new Map(
            over.captured === false
              ? []
              : ids.map((id) => [id, recorded(id, { system, tools: over.tools })]),
          ),
        prices: async () => ({ overrides: {} }),
        dailyBudgetUsd: knobs.dailyBudgetUsd,
        maxSteps: 8,
      },
      limits: { check: async () => assert.fail("a stand-in run needs no sandbox runs") },
      runsToday: async () => 0,
      complete: async () => ({ ok: false, reason: "no_model", message: "No model.", costUsd: 0 }),
    });
  const start = (ids: HarnessMethodId[], evalName: string | null = "Dates") =>
    startHarnessRun(
      {
        subject: { organizationId: ORGANIZATION_ID, projectId: PROJECT_ID },
        ...(prompt ? { promptId: prompt.id } : {}),
        methods: ids,
        ...(evalName ? { evalName } : {}),
        startedBy: "user_1",
      },
      { db, enabled: async () => true, methods, queue: async () => {} },
    );
  const run = async (ids: HarnessMethodId[] = ["gepa", "ace"], evalName?: string | null) => {
    const started = await start(ids, evalName);
    assert.ok(started.ok, JSON.stringify(started));
    const { id } = started.run;
    const advance = async () => {
      await advanceHarnessRun(PROJECT_ID, id, deps());
      const row = await getHarnessRun(PROJECT_ID, id, db);
      assert.ok(row);
      return row;
    };
    return { id, advance };
  };
  return { db, start, run, prompts, knobs };
}

test("a project with traces and no sandbox gets one stand-in result for each arm, with its fidelity", async () => {
  const t = await setup();
  const { id, advance } = await t.run();
  const ended = await advance();
  assert.equal(ended.status, "completed", ended.outcomeMessage ?? "");
  assert.equal(ended.outcomeCode, null);
  assert.equal(ended.evaluator, "stand-in");
  assert.match(ended.notes[0] ?? "", /stand-in agent .* sandboxes are not on/);

  const byArm = new Map((await armResultsOf(id, t.db)).map((row) => [row.arm, row]));
  const expected: Record<ArmName, { passed: number; madeUp: number }> = {
    baseline: { passed: 0, madeUp: 0 },
    prompt: { passed: 0, madeUp: 0.5 },
    playbook: { passed: TEST_CASES, madeUp: 0 },
    both: { passed: TEST_CASES, madeUp: 0.5 },
  };
  assert.equal(byArm.size, 4);
  for (const [arm, { passed, madeUp }] of Object.entries(expected)) {
    const row = byArm.get(arm as ArmName);
    assert.deepEqual(
      [row?.status, row?.evaluator, row?.cases, row?.passed, row?.invalid],
      ["completed", "stand-in", TEST_CASES, passed, 0],
      arm,
    );
    assert.deepEqual(row?.standIn, {
      models: ["claude-opus-5-5"],
      replacedModels: ["claude-sonnet-4-6"],
      fidelity: { matched: TEST_CASES, total: TEST_CASES },
      madeUpShare: madeUp,
      promptRecorded: true,
      notes: [],
    });
  }
  const [batch] = await t.db.select().from(harnessEvaluations);
  assert.match(
    batch?.score?.cases[0]?.toolCalls ?? "",
    /^lookup_order\(\{"order":"A1"\}\) -> \{"day":"Mon"\}/,
    "a method reads the tool calls, as from a sandbox",
  );
  const both = t.prompts.find((text) => text.includes(REWRITE) && text.includes(LESSON));
  assert.match(both ?? "", /^You are .* first\.\nToday is Sunday\.\n\n## Playbook\n/);
  assert.ok(t.prompts.includes(`${BASE_TEXT}\nToday is Sunday.`), "the baseline runs as recorded");
});

test("a baseline that leaves the recorded path makes the run unreliable, with no winner", async () => {
  const t = await setup({ drifts: true });
  const { id, advance } = await t.run(["ace"]);
  const ended = await advance();
  assert.equal(ended.status, "completed");
  assert.equal(ended.outcomeCode, "unreliable");
  assert.match(ended.outcomeMessage ?? "", /only 0 of 6 cases.*names no winner/);
  for (const { standIn } of await armResultsOf(id, t.db)) {
    assert.deepEqual(standIn?.fidelity, { matched: 0, total: TEST_CASES });
  }
});

test("with no recorded system prompt, only the baseline and the playbook run, and the run says why", async () => {
  const t = await setup({ system: null });
  const { id, advance } = await t.run();
  const ended = await advance();
  assert.equal(ended.status, "completed", ended.outcomeMessage ?? "");
  assert.deepEqual(ended.methods, ["ace"]);
  assert.match(ended.notes.join(" "), /no system prompt.*did not run/);
  const rows = await armResultsOf(id, t.db);
  assert.deepEqual(rows.map(({ arm }) => arm).sort(), ["baseline", "playbook"]);
  for (const { standIn } of rows) {
    assert.equal(standIn?.promptRecorded, false);
    assert.match(standIn?.notes[0] ?? "", /without its real system prompt/);
  }
  assert.ok(t.prompts.some((text) => text.startsWith("## Playbook")));

  const alone = await (await t.run(["gepa"])).advance();
  assert.equal(alone.outcomeCode, "no_system_prompt");
});

test("a project with no Catalog prompt trains a playbook, which the stand-in agent scores on the recorded prompt", async () => {
  const t = await setup({ inCatalog: false, sandboxesOn: true });
  const { id, advance } = await t.run(["ace"]);
  const beside = await t.start(["ace"]);
  assert.equal(beside.ok ? "ok" : beside.code, "already_running");

  const ended = await advance();
  assert.equal(ended.status, "completed", ended.outcomeMessage ?? "");
  assert.deepEqual([ended.promptId, ended.baseText, ended.evaluator], [null, "", "stand-in"]);
  assert.match(ended.notes[0] ?? "", /no Catalog prompt/);
  const [candidate, ...others] = await candidatesOf(id, t.db);
  assert.equal(others.length, 0);
  assert.deepEqual(candidate?.playbook, DRAFTS.ace.playbook);
  const passed = new Map((await armResultsOf(id, t.db)).map((row) => [row.arm, row.passed]));
  assert.deepEqual(Object.fromEntries(passed), { baseline: 0, playbook: TEST_CASES });
  const recordedPrompt = `${BASE_TEXT}\nToday is Sunday.`;
  assert.ok(t.prompts.includes(recordedPrompt), "the baseline is the recorded prompt");
  assert.ok(t.prompts.some((text) => text.startsWith(`${recordedPrompt}\n\n## Playbook`)));
});

test("a method that rewrites the prompt is refused without a Catalog prompt, and says what to do", async () => {
  const t = await setup({ inCatalog: false });
  for (const methods of [["gepa"], ["gepa", "ace"]] satisfies HarnessMethodId[][]) {
    const refused = await t.start(methods);
    assert.ok(!refused.ok);
    assert.equal(refused.code, "no_prompt");
    assert.match(refused.message, /Add the prompt of the agent to the Catalog first/);
  }
});

test("a project that a stand-in agent cannot run is refused with the reason", async () => {
  const cases: Array<[Setup, string | null, string, RegExp]> = [
    [{ consent: false }, "Dates", "no_content_access", /content reading/],
    [{ tools: false }, "Dates", "no_tool_definitions", /no tool definitions/],
    [{ captured: false }, "Dates", "no_recordings", /content capture/],
    [{ model: false }, "Dates", "no_model", /no model/],
    [{}, "Other", "no_eval", /Other/],
    [{}, null, "no_judge", /No judge/],
  ];
  for (const [over, evalName, code, message] of cases) {
    const t = await setup(over);
    const ended = await (await t.run(["ace"], evalName)).advance();
    assert.deepEqual([ended.status, ended.outcomeCode], ["refused", code]);
    assert.match(ended.outcomeMessage ?? "", message);
    assert.deepEqual(t.prompts, [], "no model runs");
  }
});

test("without an eval, a judge scores the answers, also when no sandbox eval covers the prompt", async () => {
  const t = await setup({ judge: true, sandboxesOn: true });
  const { id, advance } = await t.run(["ace"], null);
  const ended = await advance();
  assert.equal(ended.status, "completed", ended.outcomeMessage ?? "");
  assert.match(ended.notes[0] ?? "", /no sandbox eval is known to use the prompt support/);
  assert.deepEqual(
    (await armResultsOf(id, t.db)).map(({ passed }) => passed),
    [TEST_CASES, TEST_CASES],
  );
});

test("with the daily budget used, the run waits, pays nothing, and goes on later", async () => {
  const t = await setup({ dailyBudgetUsd: 0.5 });
  const { advance } = await t.run(["ace"]);
  assert.equal((await advance()).status, "training");
  assert.deepEqual(t.prompts, []);
  t.knobs.dailyBudgetUsd = 10;
  assert.equal((await advance()).status, "completed");
  const spent = await harnessSpendSince(PROJECT_ID, new Date(Date.now() - 60_000), t.db);
  assert.ok(spent > 0 && spent < 0.1, `only what the calls used stays: ${spent}`);
});

test("a run that needs more than one job keeps its cases, and runs each one a single time", async () => {
  const whole = await setup();
  await (await whole.run()).advance();

  const t = await setup();
  // Each look at the clock takes 20 seconds, so a job has time for a few cases only.
  let time = Date.now();
  t.knobs.now = () => {
    time += 20_000;
    return new Date(time);
  };
  const { advance } = await t.run();
  let jobs = 1;
  let row = await advance();
  for (; row.status !== "completed" && jobs < 60; jobs += 1) row = await advance();
  assert.equal(row.status, "completed", row.outcomeMessage ?? "");
  assert.ok(jobs > 3, `${jobs} jobs`);
  assert.deepEqual(t.prompts.toSorted(), whole.prompts.toSorted());
});
