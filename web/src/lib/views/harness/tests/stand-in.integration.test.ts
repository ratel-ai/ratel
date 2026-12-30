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
import { sessionReplaySettings } from "@/lib/views/session-replay/schema";
import { NO_CONSENT } from "../arm-answers";
import type { RecordedRun } from "../evaluators/stand-in";
import { startMeasurement } from "../measure";
import { loadHarnessRunPage } from "../page-load";
import { createHarnessDeps } from "../pipeline";
import { playbookSection } from "../playbook";
import {
  agentAnswersOf,
  armResultsOf,
  candidatesOf,
  getHarnessRun,
  harnessSpendSince,
} from "../queries";
import { advanceHarnessRun } from "../run";
import { type HarnessEvaluationRow, harnessEvaluations } from "../schema";
import { loadShares } from "../shares";
import { shipHarnessCandidate, shipStatesOf } from "../ship";
import { startHarnessRun } from "../start";
import type { Proposal } from "../trainer";
import type { ArmName, CandidateKind } from "../types";
import {
  BASE_TEXT,
  dummyTrainer,
  freeFunds,
  harnessTraces,
  methodsWith,
  seedPrompt,
  seedTurns,
  unseen,
} from "./test-support";

const REWRITE = "You are a support agent. Look up the order first.";
const LESSON = "Say the date of the delivery.";
const DRAFTS = {
  gepa: { kind: "prompt", text: REWRITE },
  ace: {
    kind: "playbook",
    playbook: { items: [{ id: "a", text: LESSON, helpful: 1, harmful: 0 }] },
  },
} satisfies Record<string, Proposal>;
const TEST_CASES = 20;
/** Passes when the answer has the word: a check, so no judge is needed. */
const SAYS_DATE: EvalScorer = {
  id: "date",
  name: "Says the date",
  gating: true,
  definition: { kind: "check", config: { path: "output", op: "contains", value: "Monday" } },
};

const LOOKUP = { name: "lookup_order", args: { order: "A1" } };

/** A recorded run: it looks up the order, one time or more, and then it answers. */
function recorded(
  turnId: string,
  over: { system?: string; tools?: boolean; lookups?: number },
): RecordedRun {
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
  const lookups = Array.from({ length: over.lookups ?? 1 }, (_, index): CloudMessage[] => {
    const id = `call_${index + 1}`;
    return [
      {
        role: "assistant",
        content: [{ type: "tool_call", id, name: LOOKUP.name, arguments: LOOKUP.args }],
      },
      { role: "tool", tool_call_id: id, content: '{"day":"Mon"}' },
    ];
  });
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
      ...lookups.map(([lookup], index) =>
        call(
          payload([ask, ...lookups.slice(0, index).flat(), lookup as CloudMessage], "tool_call"),
        ),
      ),
      call(payload([ask, ...lookups.flat(), answer], "stop")),
    ],
  };
}

/**
 * An agent that looks up the order, as the recording did. With the rewrite it also asks for the
 * carrier, which no recording has. With the rewrite and with the lesson it says the date.
 */
function agentOf(
  prompts: string[],
  drifts: () => boolean,
  asked: number[],
  asksCarrier: boolean,
): () => AgentModel {
  return () => ({
    model: "claude-opus-5-5",
    standIn: false,
    async next({ system = "", messages }) {
      asked.push(messages.length);
      const steps = [
        ...(drifts() ? [{ name: "find_carrier", args: {} }] : [LOOKUP]),
        ...(asksCarrier && system.includes(REWRITE) ? [{ name: "find_carrier", args: {} }] : []),
      ];
      const step = steps[messages.filter(({ role }) => role === "tool").length];
      if (!step) prompts.push(system);
      return {
        text: step
          ? ""
          : system.includes(LESSON) || system.includes(REWRITE)
            ? "On Monday."
            : "Soon.",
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
  /** The system prompt that the traces recorded, by turn. */
  system?: (turnId: string) => string | null;
  tools?: boolean;
  /** The lookups of each recorded run. It makes one model call more. */
  lookups?: number;
  captured?: boolean;
  consent?: boolean;
  sandboxesOn?: boolean;
  drifts?: boolean;
  /** False: with the rewrite, the agent still does what the recording did. */
  asksCarrier?: boolean;
  model?: boolean;
  judge?: boolean;
  dailyBudgetUsd?: number;
};

async function setup(over: Setup = {}) {
  const { db } = await createEvalsDb();
  const prompt = over.inCatalog === false ? null : await seedPrompt(db);
  await seedTurns(
    db,
    Array.from({ length: 32 }, (_, minute) => ({ session: `s${Math.floor(minute / 2)}`, minute })),
  );
  await seedEval(db, { name: "Dates", content: { scorers: [SAYS_DATE] } });
  const system = over.system ?? (() => `${BASE_TEXT}\nToday is Sunday.`);
  const prompts: string[] = [];
  /** The size of the conversation at each call of the agent. */
  const asked: number[] = [];
  const knobs = {
    dailyBudgetUsd: over.dailyBudgetUsd ?? 10,
    now: () => new Date(),
    /** The approved eval rules of the project. */
    rules: [] as EvalScorer[],
  };
  const models: EvalModels = {
    ...standInModels(),
    agent:
      over.model === false
        ? null
        : agentOf(prompts, () => over.drifts ?? false, asked, over.asksCarrier ?? true),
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
                ask: async ({
                  input,
                  options,
                }: {
                  input: string;
                  options: Array<{ id: string }>;
                }) => {
                  // The first option is a yes, or a reason.
                  const isNo = options[1]?.id === "no" && !input.includes("On Monday.");
                  const choice = options[isNo ? 1 : 0]?.id;
                  return { answer: { choice, confidence: 0.9 }, inputTokens: 1 };
                },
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
  const methods = methodsWith({
    gepa: dummyTrainer("gepa", DRAFTS.gepa, unseen()),
    ace: dummyTrainer("ace", DRAFTS.ace, unseen()),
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
              : ids.map((id) => [
                  id,
                  recorded(id, {
                    system: system(id) ?? undefined,
                    tools: over.tools,
                    lookups: over.lookups,
                  }),
                ]),
          ),
        prices: async () => ({ overrides: {} }),
        dailyBudgetUsd: knobs.dailyBudgetUsd,
        maxSteps: 8,
      },
      limits: { check: async () => assert.fail("a stand-in run needs no sandbox runs") },
      rules: async () => knobs.rules,
      runsToday: async () => 0,
      complete: async () => ({ ok: false, reason: "no_model", message: "No model.", costUsd: 0 }),
    });
  const start = (evalName: string | null = "Dates", part: CandidateKind = "prompt") =>
    startHarnessRun(
      {
        subject: { organizationId: ORGANIZATION_ID, projectId: PROJECT_ID },
        part,
        ...(prompt ? { promptId: prompt.id } : {}),
        ...(evalName ? { evalName } : {}),
        startedBy: "user_1",
      },
      { db, enabled: async () => true, funds: freeFunds, queue: async () => {} },
    );
  const run = async (evalName?: string | null, part?: CandidateKind) => {
    const started = await start(evalName, part);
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
  const measure = async () => {
    const started = await startMeasurement(
      {
        subject: { organizationId: ORGANIZATION_ID, projectId: PROJECT_ID },
        startedBy: "user_1",
      },
      { db, enabled: async () => true, funds: freeFunds, queue: async () => {} },
    );
    assert.ok(started.ok, JSON.stringify(started));
    await advanceHarnessRun(PROJECT_ID, started.run.id, deps());
    const row = await getHarnessRun(PROJECT_ID, started.run.id, db);
    assert.ok(row);
    return row;
  };
  const ship = async (candidateId = "") => {
    const shipped = await shipHarnessCandidate(
      { projectId: PROJECT_ID, candidateId, actor: "user_1" },
      { db, enabled: async () => true, now: () => new Date() },
    );
    assert.ok(shipped.ok, JSON.stringify(shipped));
  };
  return { db, start, run, ship, measure, prompts, asked, knobs };
}

/** A prompt for each turn, so that no text is the same in most of the traces. */
const OWN_PROMPT = (turnId: string) => `You help the person of ${turnId}. Be kind.`;

test("a Catalog prompt trains only GEPA, and each arm gets one stand-in result with its fidelity", async () => {
  const t = await setup();
  const { id, advance } = await t.run();
  const ended = await advance();
  assert.equal(ended.status, "completed", ended.outcomeMessage ?? "");
  assert.equal(ended.outcomeCode, null);
  assert.deepEqual([ended.evaluator, ended.methods], ["stand-in", ["gepa"]]);
  assert.match(ended.notes[0] ?? "", /stand-in agent .* sandboxes are not on/);

  const byArm = new Map((await armResultsOf(id, t.db)).map((row) => [row.arm, row]));
  const madeUp: Partial<Record<ArmName, number>> = { baseline: 0, prompt: 0.5 };
  assert.deepEqual([...byArm.keys()].sort(), Object.keys(madeUp).sort());
  for (const [arm, madeUpShare] of Object.entries(madeUp)) {
    const row = byArm.get(arm as ArmName);
    assert.deepEqual(
      [row?.status, row?.evaluator, row?.cases, row?.passed, row?.invalid],
      ["completed", "stand-in", TEST_CASES, arm === "prompt" ? TEST_CASES : 0, 0],
      arm,
    );
    assert.deepEqual(row?.standIn, {
      models: ["claude-opus-5-5"],
      replacedModels: ["claude-sonnet-4-6"],
      fidelity: { matched: TEST_CASES, total: TEST_CASES },
      madeUpShare,
      promptRecorded: true,
      oneStep: { cases: 0, of: TEST_CASES },
      notes: [],
    });
  }
  // The baseline makes two model calls and the candidate three: the made-up tool answer is not one.
  const [before, after] = [byArm.get("baseline"), byArm.get("prompt")];
  assert.deepEqual([before?.inputTokens, before?.outputTokens], [200, 20]);
  assert.deepEqual([after?.inputTokens, after?.outputTokens], [300, 30]);
  assert.deepEqual([before?.costChange, after?.costChange?.toFixed(2)], [null, "0.50"]);
  assert.match(ended.notes.at(-1) ?? "", /costs about 50% more than an answer of the live version/);
  const batches = await t.db.select().from(harnessEvaluations);
  const batch = batches.find(({ evaluator }: HarnessEvaluationRow) => evaluator === "stand-in");
  assert.match(
    batch?.score?.cases[0]?.toolCalls ?? "",
    /^lookup_order\(\{"order":"A1"\}\) -> \{"day":"Mon"\}/,
    "a method reads the tool calls, as from a sandbox",
  );
  assert.ok(t.prompts.includes(`${REWRITE}\nToday is Sunday.`));
  assert.ok(t.prompts.includes(`${BASE_TEXT}\nToday is Sunday.`), "the baseline runs as recorded");
});

test("the page has both answers of each test case with the verdict of the rule, and how the part was trained", async () => {
  const t = await setup();
  const { id, advance } = await t.run();
  await advance();
  const model = await loadHarnessRunPage(PROJECT_ID, id, t.db);
  assert.deepEqual(model?.proof?.counts, { better: TEST_CASES, worse: 0, same: 0, unscored: 0 });
  const [first] = model?.proof?.cases ?? [];
  assert.equal(first?.change, "better");
  assert.match(first?.question.text ?? "", /^Where is the order of /);
  assert.deepEqual(
    [first?.before.answer.text, first?.before.verdict],
    ["Soon.", "Failed"],
    "the answer before",
  );
  assert.match(first?.before.reasons.join() ?? "", /^Broke "Says the date"\. ./);
  assert.deepEqual([first?.after.answer.text, first?.after.verdict], ["On Monday.", "Passed"]);
  assert.match(first?.after.reasons.join() ?? "", /^Passed "Says the date"\./);
  const facts = new Map(model?.training.map((fact) => [fact.id, fact.text]));
  const run = await getHarnessRun(PROJECT_ID, id, t.db);
  assert.ok(facts.get("tasks")?.startsWith(`${run?.split?.train.length} tasks from your traces`));
  assert.equal(facts.get("versions"), "1 prompt");
  assert.match(facts.get("test") ?? "", new RegExp(`^${TEST_CASES}, from sessions`));
  assert.match(facts.get("cost") ?? "", /^\$\d.* of model calls$/);
  assert.equal(facts.get("rules"), "Says the date");
});

test("a project that turns content reading off shows each verdict, and why the text is missing", async () => {
  const t = await setup();
  const { id, advance } = await t.run();
  await advance();
  await t.db.insert(sessionReplaySettings).values({ projectId: PROJECT_ID, readContent: false });
  const model = await loadHarnessRunPage(PROJECT_ID, id, t.db);
  assert.equal(model?.proof?.cases.length, TEST_CASES);
  for (const { question, before, after } of model?.proof?.cases ?? []) {
    for (const one of [question, before.answer, after.answer]) {
      assert.deepEqual(one, { text: null, missing: NO_CONSENT });
    }
    assert.deepEqual(
      [before.verdict, before.reasons, after.verdict, after.reasons],
      ["Failed", ['Broke "Says the date".'], "Passed", ['Passed "Says the date".']],
    );
  }
  assert.doesNotMatch(JSON.stringify(model?.proof), /Monday|Soon|Where is the order/);
});

/** How many times a text is in another one. */
const times = (text: string, part: string) => text.split(part).length - 1;

test("a project improves its prompt and then its playbook, each on top of what is live", async () => {
  /** What the agent had when it made the traces. */
  let live = BASE_TEXT;
  const t = await setup({
    asksCarrier: false,
    system: () => `${live}\nToday is Sunday.`,
  });
  const first = await t.run("Dates", "prompt");
  const improved = await first.advance();
  assert.deepEqual([improved.outcomeCode, improved.methods], [null, ["gepa"]]);
  await t.ship((await candidatesOf(first.id, t.db))[0]?.id);

  t.prompts.splice(0);
  const second = await t.run("Dates", "playbook");
  const learned = await second.advance();
  assert.deepEqual([learned.status, learned.outcomeCode], ["completed", null]);
  assert.deepEqual(
    [learned.part, learned.methods, learned.baseText],
    ["playbook", ["ace"], REWRITE],
  );
  assert.match(learned.notes[1] ?? "", /Of the 12 recorded answers.*12 come from an older prompt/);
  const byArm = new Map((await armResultsOf(second.id, t.db)).map((row) => [row.arm, row]));
  assert.deepEqual([...byArm.keys()].sort(), ["baseline", "playbook"]);
  assert.equal(byArm.get("baseline")?.passed, TEST_CASES, "it is the live prompt, not the old one");
  assert.equal(byArm.get("baseline")?.standIn?.olderTraces, TEST_CASES);
  const texts = new Set(t.prompts);
  assert.equal(texts.size, 2, "the live prompt, alone and with the playbook");
  for (const text of texts) {
    assert.ok(text.startsWith(`${REWRITE}\nToday is Sunday.`), text);
    assert.ok(times(text, "## Playbook") <= 1);
  }
  await t.ship((await candidatesOf(second.id, t.db))[0]?.id);

  // The versions with the new prompt ran in the playbook run already.
  t.prompts.splice(0);
  const measured = await t.measure();
  assert.deepEqual([measured.status, measured.outcomeCode], ["completed", null]);
  assert.deepEqual(measured.split?.test, learned.split?.test);
  assert.equal(new Set(t.prompts).size, 2, "the old prompt, alone and with the playbook");
  assert.ok(t.prompts.every((text) => text.startsWith(`${BASE_TEXT}\nToday is Sunday.`)));
  const { result } = await loadShares(PROJECT_ID, t.db);
  // Each part alone passes all cases, so they share the gain. On top of the other, each adds nothing.
  assert.deepEqual([result?.before, result?.after], [0, 1]);
  assert.deepEqual(
    result?.shares.map(({ change }) => change),
    [0.5, 0.5],
  );
  assert.deepEqual(
    result?.onTop.map(({ change }) => change),
    [0, 0],
  );

  // The traces have the live playbook now: each arm still has it one time.
  t.prompts.splice(0);
  live = `${REWRITE}\n\n${playbookSection(DRAFTS.ace.playbook)}`;
  await seedTurns(
    t.db,
    Array.from({ length: 32 }, (_, index) => ({ session: `new-${index}`, minute: 100 + index })),
  );
  const third = await t.run("Dates", "prompt");
  const ended = await third.advance();
  assert.equal(ended.basePlaybookVersion, 1);
  assert.equal(ended.outcomeCode, "no_candidate", "the dummy writes the live prompt again");
});

test("the live playbook is in both arms of a prompt run, one time each", async () => {
  // Half of the traces are from after the ship of the playbook.
  let isShipped = false;
  let odd = false;
  const t = await setup({
    asksCarrier: false,
    system: () => {
      odd = !odd;
      const section = playbookSection(DRAFTS.ace.playbook);
      return isShipped && odd ? `${BASE_TEXT}\n\n${section}` : BASE_TEXT;
    },
  });
  const learned = await t.run("Dates", "playbook");
  assert.equal((await learned.advance()).outcomeCode, null);
  await t.ship((await candidatesOf(learned.id, t.db))[0]?.id);
  isShipped = true;
  t.prompts.splice(0);
  const { id, advance } = await t.run("Dates", "prompt");
  const ended = await advance();
  assert.deepEqual(
    [ended.status, ended.outcomeCode],
    ["completed", null],
    ended.outcomeMessage ?? "",
  );
  const arms = (await armResultsOf(id, t.db)).map(({ arm }) => arm).sort();
  assert.deepEqual(arms, ["baseline", "prompt"]);
  assert.equal(new Set(t.prompts).size, 2);
  for (const text of t.prompts) {
    assert.deepEqual([times(text, "## Playbook"), times(text, LESSON)], [1, 1], text);
  }
  assert.ok(t.prompts.some((text) => text.startsWith(REWRITE)));
  assert.ok(t.prompts.some((text) => text.startsWith(`${BASE_TEXT}\n\n## Playbook`)));
});

test("a baseline that leaves the recorded path makes the run unreliable, with no winner", async () => {
  const t = await setup({ drifts: true });
  const { id, advance } = await t.run();
  const ended = await advance();
  assert.equal(ended.status, "completed");
  assert.equal(ended.outcomeCode, "unreliable");
  assert.match(ended.outcomeMessage ?? "", /only 0 of 20 cases.*names no winner/);
  for (const { standIn } of await armResultsOf(id, t.db)) {
    assert.deepEqual(standIn?.fidelity, { matched: 0, total: TEST_CASES });
  }
});

test("a playbook run without any prompt trains ACE, and the result says so", async () => {
  const t = await setup({ inCatalog: false, system: () => null });
  const { id, advance } = await t.run("Dates", "playbook");
  const ended = await advance();
  assert.equal(ended.status, "completed", ended.outcomeMessage ?? "");
  assert.deepEqual(ended.methods, ["ace"]);
  const rows = await armResultsOf(id, t.db);
  assert.deepEqual(rows.map(({ arm }) => arm).sort(), ["baseline", "playbook"]);
  for (const { standIn } of rows) {
    assert.equal(standIn?.promptRecorded, false);
    assert.match(standIn?.notes[0] ?? "", /without its real system prompt/);
  }
  assert.ok(t.prompts.some((text) => text.startsWith("## Playbook")));
});

test("with no prompt that the traces share, a prompt run is refused, and a playbook goes after each recorded prompt", async () => {
  const t = await setup({ inCatalog: false, sandboxesOn: true, system: OWN_PROMPT });
  const refused = await (await t.run()).advance();
  assert.deepEqual([refused.status, refused.outcomeCode], ["refused", "no_shared_prompt"]);
  assert.match(refused.outcomeMessage ?? "", /Improve the playbook instead/);
  assert.equal(t.prompts.length, 0, "no model runs");

  const { id, advance } = await t.run("Dates", "playbook");
  const beside = await t.start();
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
  const recordedPrompt = OWN_PROMPT(ended.split?.test[0]?.id ?? "");
  assert.ok(t.prompts.includes(recordedPrompt), "the baseline is the recorded prompt");
  assert.ok(t.prompts.some((text) => text.startsWith(`${recordedPrompt}\n\n## Playbook`)));
});

test("traces that share a prompt train GEPA without the Catalog, and the candidate keeps its text", async () => {
  // The date is another one in each trace: the candidate must not lose it.
  let first: string | null = null;
  const system = (turnId: string) => {
    first ??= turnId;
    return turnId === first ? BASE_TEXT : `${BASE_TEXT}\nThe order is ${turnId}.`;
  };
  const t = await setup({ inCatalog: false, system });
  const { id, advance } = await t.run();
  const ended = await advance();
  assert.equal(ended.status, "completed", ended.outcomeMessage ?? "");
  assert.deepEqual([ended.methods, ended.promptId, ended.baseText], [["gepa"], null, BASE_TEXT]);
  assert.match(ended.notes[1] ?? "", /32 of 32 cases have the same one/);
  const [candidate] = await candidatesOf(id, t.db);
  assert.deepEqual([candidate?.promptText, candidate?.promptVersionId], [REWRITE, null]);
  const arms = (await armResultsOf(id, t.db)).map(({ arm }) => arm).sort();
  assert.deepEqual(arms, ["baseline", "prompt"]);
  const turn = ended.split?.test[0]?.id;
  assert.ok(t.prompts.includes(`${REWRITE}\nThe order is ${turn}.`));

  const ship = await shipHarnessCandidate(
    { projectId: PROJECT_ID, candidateId: candidate?.id ?? "", actor: "user_1" },
    { db: t.db, enabled: async () => true, now: () => new Date() },
  );
  assert.equal(ship.ok ? "ok" : ship.code, "not_in_catalog");
  const state = candidate && (await shipStatesOf(ended, [candidate], t.db)).get(candidate.id);
  assert.deepEqual([state?.state, state?.canShip], ["closed", false]);
  assert.match(state?.reason ?? "", /Copy the text/);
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
    const ended = await (await t.run(evalName)).advance();
    assert.deepEqual([ended.status, ended.outcomeCode], ["refused", code]);
    assert.match(ended.outcomeMessage ?? "", message);
    assert.deepEqual(t.prompts, [], "no model runs");
  }
});

test("without an eval, a judge scores the answers, also when no sandbox eval covers the prompt", async () => {
  const t = await setup({ judge: true, sandboxesOn: true });
  const { id, advance } = await t.run(null);
  const ended = await advance();
  assert.equal(ended.status, "completed", ended.outcomeMessage ?? "");
  assert.match(ended.notes[0] ?? "", /no sandbox eval is known to use the prompt support/);
  assert.deepEqual(
    Object.fromEntries((await armResultsOf(id, t.db)).map(({ arm, passed }) => [arm, passed])),
    { baseline: 0, prompt: TEST_CASES },
  );
});

test("without an eval, the approved rules of the project score a run, and the run keeps them", async () => {
  const t = await setup();
  const rules = ["a", "b", "c"].map((id) => ({ ...SAYS_DATE, id, name: `Rule ${id}` }));
  t.knobs.rules = rules;
  const { id, advance } = await t.run(null);
  await advance();
  const run = await getHarnessRun(PROJECT_ID, id, t.db);
  assert.equal(run?.status, "completed", run?.outcomeMessage ?? "");
  assert.deepEqual(
    run?.rules?.map(({ name }) => name),
    ["Rule a", "Rule b", "Rule c"],
  );
  const facts = (await loadHarnessRunPage(PROJECT_ID, id, t.db))?.training ?? [];
  assert.equal(facts.find((fact) => fact.id === "rules")?.text, "Rule a, Rule b and Rule c");
});

test("a long run costs one agent call for each variant, at the same step, and the result says so", async () => {
  // Seven lookups and the answer: eight model calls.
  const t = await setup({ judge: true, lookups: 7 });
  const { id, advance } = await t.run(null);
  const ended = await advance();
  assert.equal(ended.status, "completed", ended.outcomeMessage ?? "");
  const arms = await armResultsOf(id, t.db);
  assert.deepEqual(Object.fromEntries(arms.map(({ arm, passed }) => [arm, passed])), {
    baseline: 0,
    prompt: TEST_CASES,
  });
  for (const { standIn } of arms) {
    assert.deepEqual(standIn?.oneStep, { cases: TEST_CASES, of: TEST_CASES });
    assert.deepEqual(standIn?.fidelity, { matched: TEST_CASES, total: TEST_CASES });
    assert.deepEqual(standIn?.notes, []);
  }
  // One call for each answer of the run: the question and seven lookups with their answers.
  const { training, test: tested } = await agentAnswersOf(id, t.db);
  assert.equal(tested, 2 * TEST_CASES);
  assert.deepEqual(t.asked, Array(training + tested).fill(15));
});

test("six model calls replay in full", async () => {
  const t = await setup({ judge: true, lookups: 5 });
  const { id, advance } = await t.run(null);
  await advance();
  for (const { standIn } of await armResultsOf(id, t.db)) {
    assert.deepEqual(standIn?.oneStep, { cases: 0, of: TEST_CASES });
  }
  assert.ok(t.asked.includes(1), "it starts at the question");
});

test("a scorer that needs the final answer runs the long case in full, and the notes say so", async () => {
  const t = await setup({ lookups: 7 });
  const { id, advance } = await t.run();
  await advance();
  for (const { standIn } of await armResultsOf(id, t.db)) {
    assert.deepEqual(standIn?.oneStep, { cases: 0, of: TEST_CASES });
    assert.match(
      standIn?.notes[0] ?? "",
      /^20 of 20 cases have more than 6 model calls and ran in full/,
    );
  }
  assert.ok(t.asked.includes(1));
});

test("with the daily budget used, the run waits, pays nothing, and goes on later", async () => {
  const t = await setup({ dailyBudgetUsd: 0.5 });
  const { advance } = await t.run();
  assert.equal((await advance()).status, "training");
  assert.deepEqual(t.prompts, []);
  t.knobs.dailyBudgetUsd = 10;
  assert.equal((await advance()).status, "completed");
  const spent = await harnessSpendSince(PROJECT_ID, new Date(Date.now() - 60_000), t.db);
  assert.ok(spent > 0 && spent < 0.2, `only what the calls used stays: ${spent}`);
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
  for (; row.status !== "completed" && jobs < 200; jobs += 1) row = await advance();
  assert.equal(row.status, "completed", row.outcomeMessage ?? "");
  assert.ok(jobs > 3, `${jobs} jobs`);
  assert.deepEqual(t.prompts.toSorted(), whole.prompts.toSorted());
});
