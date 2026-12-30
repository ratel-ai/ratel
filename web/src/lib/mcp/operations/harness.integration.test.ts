import assert from "node:assert/strict";
import { test } from "node:test";
import { eq, sql } from "drizzle-orm";
import type { McpAuthContext } from "@/lib/mcp/auth";
import { dispatchOperation } from "@/lib/mcp/dispatch";
import { harnessOperations } from "@/lib/mcp/operations/harness";
import { buildRegistry } from "@/lib/mcp/registry";
import { telemetryReadClient } from "@/lib/platform/clickhouse/read-store";
import { createEvalsDb, ORGANIZATION_ID, PROJECT_ID } from "@/lib/views/evals/tests/support";
import { VERSIONS } from "@/lib/views/harness/measure";
import { loadHarnessRunPage } from "@/lib/views/harness/page-load";
import { armResultsOf, storeCandidate, updateHarnessRun } from "@/lib/views/harness/queries";
import { type CostDeps, loadRoundCost } from "@/lib/views/harness/round-cost";
import {
  harnessArmResults,
  harnessDecisions,
  harnessLiveTexts,
  harnessMeasurements,
  harnessRuns,
} from "@/lib/views/harness/schema";
import { loadSettings, type SettingsDeps } from "@/lib/views/harness/settings";
import { loadShares } from "@/lib/views/harness/shares";
import { sharesView } from "@/lib/views/harness/shares-view";
import { every, seedTraffic } from "@/lib/views/harness/tests/live-world";
import {
  BASE_TEXT,
  freeFunds,
  seedPrompt,
  seedRules,
  seedTurns,
} from "@/lib/views/harness/tests/test-support";
import type { LiveScores } from "@/lib/views/harness/track";
import type { ArmName, CaseResult } from "@/lib/views/harness/types";

const REWRITE = "You are a support agent. Look up the order first.";
const LESSON = { id: "a", text: "Say the date.", helpful: 1, harmful: 0 };
const side = (passed: number, runs: number) => ({ passed, runs, passRate: passed / runs });
const LIVE: LiveScores = {
  total: { before: side(20, 50), after: side(24, 30) },
  scorers: [{ id: "s1", name: "Resolved", before: side(20, 50), after: side(24, 30) }],
  afterAny: 30,
};

async function setup({ enabled = true, optIn = true, funds = freeFunds } = {}) {
  const { db } = await createEvalsDb();
  const prompt = await seedPrompt(db);
  const queued: string[] = [];
  const costDeps: CostDeps = {
    db,
    costs: async (_projectId, ids) =>
      new Map(ids.map((id) => [id, { costUsd: 0.02, tokens: 10, priced: true, source: "events" }])),
  };
  const track = { db, now: () => new Date(), scores: async () => LIVE };
  const settingsDeps: SettingsDeps = {
    db,
    client: telemetryReadClient,
    enabled: async () => enabled,
    now: () => new Date(),
    tracesSharePrompt: async () => false,
  };
  const registry = buildRegistry(
    harnessOperations({
      db: () => db,
      enabled: async () => enabled,
      start: () => ({
        db,
        enabled: async () => enabled,
        funds,
        queue: async (_projectId, runId) => queued.push(runId),
      }),
      track: () => track,
      costs: () => costDeps,
      ownAgent: async () => ({ ok: true, evalId: "e" }),
      ship: () => ({ db, enabled: async () => enabled, now: () => new Date() }),
      settings: () => settingsDeps,
      organizationIdOf: async () => ORGANIZATION_ID,
      contentOptIn: async () => optIn,
    }),
  );
  const auth: McpAuthContext = {
    kind: "api-key",
    projectId: PROJECT_ID,
    apiKeyId: "key-1",
    scopes: ["*"],
    organization: { id: ORGANIZATION_ID, slug: "acme", effectivePlan: "pro" },
  };
  const call = (id: string, params: Record<string, unknown> = {}, as: McpAuthContext = auth) =>
    dispatchOperation(id, params, {
      registry,
      auth: as,
      projectOwner: async () => ({ organizationId: ORGANIZATION_ID }),
      onHold: async () => false,
    });
  const read = async (id: string, params: Record<string, unknown> = {}) => {
    const answer = await call(id, params);
    assert.ok(answer.ok, JSON.stringify(answer));
    // biome-ignore lint/suspicious/noExplicitAny: the JSON that a client reads
    return answer.data as any;
  };
  return { db, prompt, queued, costDeps, settingsDeps, track, call, read };
}

type T = Awaited<ReturnType<typeof setup>>;

/** Gives the run a candidate and these arms, one letter for each case: p(ass) or f(ail). */
async function finish({ db }: T, runId: string, arms: Partial<Record<ArmName, string>>) {
  const method = arms.playbook ? "ace" : "gepa";
  const run = await updateHarnessRun(
    runId,
    { status: "scoring", methods: [method], notes: [`${method} ran because of the test.`] },
    db,
  );
  const prompt =
    arms.prompt &&
    (await storeCandidate(
      run,
      "gepa",
      { kind: "prompt", text: REWRITE, summary: "Looks up the order." },
      db,
    ));
  const playbook =
    arms.playbook &&
    (await storeCandidate(
      run,
      "ace",
      { kind: "playbook", playbook: { items: [LESSON] }, summary: "One lesson." },
      db,
    ));
  for (const [arm, results] of Object.entries(arms) as Array<[ArmName, string]>) {
    const caseResults = [...results].map(
      (letter, at): CaseResult => ({ caseId: `c${at}`, result: letter === "p" ? "pass" : "fail" }),
    );
    const passed = caseResults.filter(({ result }) => result === "pass").length;
    await db.insert(harnessArmResults).values({
      projectId: PROJECT_ID,
      runId,
      arm,
      promptCandidateId: prompt && arm === "prompt" ? prompt.id : null,
      playbookCandidateId: playbook && arm === "playbook" ? playbook.id : null,
      status: "completed",
      evaluator: "sandbox",
      cases: results.length,
      passed,
      failed: results.length - passed,
      invalid: 0,
      passRate: passed / results.length,
      caseResults,
      costChange: arm === "baseline" ? null : 0.24,
    });
  }
  await updateHarnessRun(runId, { status: "completed", finishedAt: new Date() }, db);
}

test("a run starts over MCP, is in the list, and is read with its method, its arms and its candidate", async () => {
  const t = await setup();
  const { run } = await t.read("start_harness_run", { part: "prompt", promptId: t.prompt.id });
  assert.deepEqual(t.queued, [run.id]);
  assert.deepEqual([run.status, run.startedBy], ["queued", "mcp:key:key-1"]);
  const open = await t.read("get_harness_run", { runId: run.id });
  assert.deepEqual([open.arms, open.candidates, open.run.part], [[], [], "prompt"]);

  await finish(t, run.id, { prompt: "fppf", baseline: "pfff" });
  const { runs } = await t.read("list_harness_runs");
  assert.deepEqual(
    runs.map((one: { id: string; status: string }) => [one.id, one.status]),
    [[run.id, "completed"]],
  );

  const ended = await t.read("get_harness_run", { runId: run.id });
  assert.deepEqual(
    ended.arms.map((one: { arm: string; passRate: number }) => [one.arm, one.passRate]),
    [
      ["baseline", 0.25],
      ["prompt", 0.5],
    ],
  );
  const [baseline, prompt] = ended.arms;
  assert.ok(baseline.interval.low < 0.25 && baseline.interval.high > 0.25);
  assert.equal(baseline.changed, null);
  assert.deepEqual(prompt.changed, { better: ["c1", "c2"], worse: ["c0"] });
  assert.equal(ended.run.method, "gepa");
  assert.match(ended.run.notes[0], /^gepa ran because/);
  assert.equal(ended.baseText, BASE_TEXT);
  assert.deepEqual(
    ended.candidates.map((one: { text: string; playbook: unknown }) => [one.text, one.playbook]),
    [[REWRITE, null]],
  );
});

/** Gives each case an answer and the verdict of a rule, as the stand-in agent keeps them. */
async function answer({ db }: T, runId: string) {
  for (const row of await armResultsOf(runId, db)) {
    const standIn = (row.caseResults ?? []).map(({ caseId, result }) => ({
      score: {
        caseId,
        result: result === "pass" ? ("pass" as const) : ("fail" as const),
        reasons: [],
        output: `${row.arm} answers ${caseId}`,
        toolCalls: null,
        rules: [
          {
            name: "Resolved",
            status: result === "pass" ? ("pass" as const) : ("fail" as const),
            reason: `Why ${row.arm} ${caseId}`,
          },
        ],
      },
      costUsd: null,
      latencyMs: null,
      replay: null,
    }));
    await db
      .update(harnessArmResults)
      .set({ ref: { standIn } })
      .where(eq(harnessArmResults.id, row.id));
  }
}

test("a run has the before and after of the page, both answers of each changed case and the full text", async () => {
  const t = await setup();
  const { run } = await t.read("start_harness_run", { part: "prompt", promptId: t.prompt.id });
  assert.equal((await t.read("get_harness_run", { runId: run.id })).result, null);
  await finish(t, run.id, { baseline: "fffffffffffffp", prompt: "pppppppppppppf" });
  await answer(t, run.id);
  const { result, candidates } = await t.read("get_harness_run", { runId: run.id });
  const page = await loadHarnessRunPage(PROJECT_ID, run.id, t.db, t.track);
  assert.equal(result.title, page?.gain?.title);
  assert.deepEqual(result.counts, page?.proof?.counts);
  assert.deepEqual(result.costPerAnswer, {
    change: 0.24,
    text: "Each answer costs about 24% more.",
    warning: true,
  });
  assert.deepEqual(
    result.training,
    page?.training.map(({ label, text }) => ({ label, text })),
  );
  assert.deepEqual([result.proven, result.before.passed, result.after.passed], [true, 1, 13]);
  assert.equal(candidates[0].text, page?.prompt?.text);
  // The case that got worse is first and is never cut.
  const [worse, better] = result.changedCases;
  assert.deepEqual([worse.change, worse.turnId], ["worse", "c13"]);
  assert.deepEqual(
    [better.before.answer, better.before.verdict, better.after.answer, better.after.verdict],
    ["baseline answers c0", "Failed", "prompt answers c0", "Passed"],
  );
  assert.deepEqual(better.after.reasons, ['Passed "Resolved". Why prompt c0']);
  assert.deepEqual([result.changedCases.length, result.betterCasesNotShown], [11, 3]);
});

test("without the consent of the project a member reads the verdicts of the cases, not their text", async () => {
  const t = await setup({ optIn: false });
  const { run } = await t.read("start_harness_run", { part: "playbook" });
  await finish(t, run.id, { baseline: "f", playbook: "p" });
  await answer(t, run.id);
  const organization = { id: ORGANIZATION_ID, slug: "acme", effectivePlan: "pro" as const };
  const member: McpAuthContext = {
    kind: "oauth",
    externalUserId: "user-1",
    userId: "user-1",
    memberships: [{ organizationId: ORGANIZATION_ID, role: "member", organization }],
  };
  for (const as of [undefined, member]) {
    const read = await t.call("get_harness_run", { projectId: PROJECT_ID, runId: run.id }, as);
    assert.ok(read.ok, JSON.stringify(read));
    const text = JSON.stringify(read.data);
    assert.doesNotMatch(text, /answers c0|Why (baseline|playbook)/);
    assert.match(text, /"verdict":"Passed"/);
  }
});

test("without the project's consent a key reads the numbers and none of the learned text", async () => {
  const t = await setup({ optIn: false });
  const { run } = await t.read("start_harness_run", { part: "playbook" });
  await finish(t, run.id, { baseline: "f", playbook: "p" });
  const ended = await t.read("get_harness_run", { runId: run.id });
  assert.equal(ended.contentWithheld, true);
  assert.equal(ended.arms.length, 2);
  assert.deepEqual(
    ended.candidates.map((one: { lessons: number | null }) => one.lessons),
    [1],
  );
  const text = JSON.stringify(ended);
  for (const hidden of [REWRITE, LESSON.text, BASE_TEXT, "One lesson."]) {
    assert.ok(!text.includes(hidden), hidden);
  }
});

test("a start that cannot run says why, and with the switch off nothing answers", async () => {
  const t = await setup();
  const errorOf = async (answer: ReturnType<typeof t.call>) => {
    const result = await answer;
    assert.ok(!result.ok);
    return result;
  };
  const unknown = await errorOf(
    t.call("start_harness_run", { part: "prompt", promptId: ORGANIZATION_ID }),
  );
  assert.equal(unknown.error, "not_found");
  const unchosen = await errorOf(t.call("start_harness_run", { promptId: t.prompt.id }));
  assert.equal(unchosen.error, "invalid_params", "nothing picks a part");
  const { run } = await t.read("start_harness_run", { part: "prompt" });
  assert.equal(run.prompt, null);
  // One run at a time, whichever part it trains.
  for (const part of ["prompt", "playbook"]) {
    assert.equal((await errorOf(t.call("start_harness_run", { part }))).error, "conflict");
  }
  assert.equal(
    (await errorOf(t.call("get_harness_run", { runId: t.prompt.id }))).error,
    "not_found",
  );

  const off = await setup({ enabled: false });
  for (const [id, params] of [
    ["start_harness_run", { part: "prompt" }],
    ["list_harness_runs", {}],
    ["get_harness_settings", {}],
    ["list_harness_decisions", {}],
    ["change_harness_settings", { playbook: false }],
    ["get_harness_run", { runId: run.id }],
    ["approve_harness_candidate", { candidateId: run.id }],
    ["withdraw_harness_playbook", { candidateId: run.id }],
    ["mark_harness_live", { candidateId: run.id }],
    ["take_back_harness_text", { candidateId: run.id }],
  ] as const) {
    assert.equal((await errorOf(off.call(id, params))).error, "forbidden", id);
  }
  assert.equal((await off.db.select().from(harnessRuns)).length, 0);
});

test("a round that the edition refuses, or that does not fit in the month, does not start", async () => {
  const refusing = {
    ...freeFunds,
    training: { mayTrain: async () => ({ ok: false as const, message: "Not in this plan." }) },
  };
  const expensive = {
    ...freeFunds,
    prices: async () => ({ answerUsd: 1, judgeUsdPerToken: 0, rules: 1 }),
  };
  for (const [funds, error, reason] of [
    [refusing, "forbidden", /Not in this plan/],
    [expensive, "conflict", /can cost up to \$185.*monthly limit of \$25/],
  ] as const) {
    const t = await setup({ funds });
    const answer = await t.call("start_harness_run", { part: "playbook" });
    assert.ok(!answer.ok);
    assert.equal(answer.error, error);
    assert.match(JSON.stringify(answer), reason);
    assert.equal((await t.db.select().from(harnessRuns)).length, 0);
  }
});

test("a client reads the settings and changes them, but not the project agent", async () => {
  const t = await setup();
  const before = await t.read("get_harness_settings");
  assert.deepEqual(
    before.parts.map((one: { part: string; on: boolean }) => [one.part, one.on]),
    [
      ["prompt", false],
      ["playbook", false],
    ],
  );
  assert.deepEqual([before.month.limitUsd, before.month.leftUsd, before.minRules], [25, 25, 3]);
  assert.match(before.parts[1].blocked, /3 approved eval rules/);
  const refused = await t.call("change_harness_settings", { playbook: true });
  assert.ok(!refused.ok);
  assert.equal(refused.error, "invalid_params");

  await seedRules(t.db);
  const changed = await t.read("change_harness_settings", { playbook: true, monthlyLimitUsd: 10 });
  assert.deepEqual([changed.parts[1].on, changed.month.limitUsd], [true, 10]);
  assert.deepEqual(await t.read("get_harness_settings"), changed);
  assert.equal(changed.rules.length, 3);

  assert.deepEqual(await t.read("list_harness_decisions"), {
    count: 0,
    decisions: [],
    history: [],
  });
  await t.db.insert(harnessDecisions).values({
    projectId: PROJECT_ID,
    day: "2026-11-20",
    outcome: "blocked",
    code: "tool_errors",
    reason: "Tool errors rose.",
    numbers: { rules: [], place: null, toolErrors: null, confirms: null },
    decidedAt: new Date(),
  });
  const { decisions, history } = await t.read("list_harness_decisions");
  assert.deepEqual(
    history.map(({ text }: { text: string }) => text),
    ["Tool errors rose."],
  );
  assert.deepEqual([decisions[0].outcome, decisions[0].reason], ["blocked", "Tool errors rose."]);

  const agent = await t.call("change_harness_settings", { playbook: false }, {
    kind: "project-agent",
    projectId: PROJECT_ID,
  } as McpAuthContext);
  assert.ok(!agent.ok);
  assert.equal(agent.error, "forbidden");
});

test("the answer that turns a part on warns about a rule that fails often", async () => {
  const t = await setup();
  const [strict] = await seedRules(t.db);
  assert.ok(strict);
  await t.db.execute(sql`update trace_scorers set updated_at = now() - interval '30 days'`);
  await seedTraffic(
    { db: t.db, projectId: PROJECT_ID, now: new Date(), rules: [strict] },
    { days: [9, 0], tasks: 50, fails: every(2) },
  );
  const { parts, warning, ratesNotKnown } = await t.read("change_harness_settings", {
    playbook: true,
  });
  assert.equal(parts[1].on, true);
  assert.match(warning.message, /1 rule passes less than 80%.*too strict.*change_scorer/);
  assert.deepEqual(
    warning.rules.map((rule: Record<string, unknown>) => [
      rule.scorerId,
      rule.passRate,
      rule.scoredTasks,
    ]),
    [[strict, 0.5, 50]],
  );
  assert.match(ratesNotKnown, /“Cheap”, “No error”/);

  const page = (await loadSettings(PROJECT_ID, t.settingsDeps)).ruleWarning;
  const settings = await t.read("get_harness_settings");
  assert.deepEqual(
    settings.warning.rules.map((rule: Record<string, unknown>) => [
      rule.scorerId,
      rule.passRate,
      rule.scoredTasks,
    ]),
    page.low?.rules.map(({ id, passRate, scored }) => [id, passRate, scored]),
    "the page and MCP give the same rates",
  );
});

test("the list says what a new run costs at most, as the page does", async () => {
  const t = await setup();
  const costOf = async () => {
    const { newRun } = await t.read("list_harness_runs");
    assert.deepEqual(newRun, await loadRoundCost(PROJECT_ID, t.costDeps));
    return newRun;
  };
  assert.equal((await costOf()).maxCostUsd, null);
  await t.read("start_harness_run", { part: "prompt", promptId: t.prompt.id });
  await seedTurns(t.db, [{ session: "s", minute: 1 }]);
  assert.equal((await costOf()).maxCostUsd?.toFixed(2), "3.60");
  assert.equal(t.queued.length, 1, "to read the cost starts nothing");
});

test("a candidate is approved and shipped over MCP, but not by the project agent", async () => {
  const t = await setup();
  const { run } = await t.read("start_harness_run", { part: "prompt", promptId: t.prompt.id });
  await finish(t, run.id, { baseline: "f", prompt: "p" });
  const candidateOf = async (runId: string) =>
    (await t.read("get_harness_run", { runId })).candidates[0];
  const approve = async ({ id }: { id: string }, kind: string, version: number) => {
    const shipped = await t.read("approve_harness_candidate", { candidateId: id });
    assert.deepEqual([shipped.kind, shipped.version, shipped.already], [kind, version, false]);
    assert.equal((await t.read("approve_harness_candidate", { candidateId: id })).already, true);
  };
  const prompt = await candidateOf(run.id);
  assert.equal(prompt.ship.state, "ready");
  await approve(prompt, "prompt", t.prompt.version + 1);

  const { run: second } = await t.read("start_harness_run", { part: "playbook" });
  assert.deepEqual(
    [second.part, second.prompt.name, second.prompt.baseVersion],
    ["playbook", "support", t.prompt.version + 1],
  );
  await finish(t, second.id, { baseline: "f", playbook: "p" });
  const playbook = await candidateOf(second.id);
  assert.equal(playbook.ship.state, "ready");
  assert.match(playbook.playbookMarkdown, /^## Playbook[\s\S]*- Say the date\./);

  const agent: McpAuthContext = { kind: "project-agent", projectId: PROJECT_ID } as McpAuthContext;
  const refused = await t.call("approve_harness_candidate", { candidateId: playbook.id }, agent);
  assert.ok(!refused.ok);
  assert.equal(refused.error, "forbidden");
  await approve(playbook, "playbook", 1);
  assert.equal((await candidateOf(run.id)).ship.state, "live");
  // The answer has the kept comparison, which the page and the history tell too.
  const early = await t.read("get_harness_run", { runId: second.id });
  assert.deepEqual([early.live.verdict, early.live.measured], ["not_enough_data", null]);
  const { total, scorers } = LIVE;
  await t.db.update(harnessLiveTexts).set({ verdict: "better", sides: { ...total, scorers } });
  const after = await t.read("get_harness_run", { runId: second.id });
  assert.equal(after.candidates[0].ship.state, "live");
  assert.deepEqual(
    [after.live.arm, after.live.verdict, after.live.predicted, after.live.runsAfter],
    ["playbook", "better", { before: 0, after: 1 }, 30],
  );
  assert.deepEqual(
    [after.live.measured.before.passRate, after.live.measured.after.passRate],
    [0.4, 0.8],
  );
  const byAgent = await t.call("withdraw_harness_playbook", { candidateId: playbook.id }, agent);
  assert.ok(!byAgent.ok);
  assert.equal(byAgent.error, "forbidden");
  const withdrawn = await t.read("withdraw_harness_playbook", { candidateId: playbook.id });
  assert.ok(withdrawn.endedAt);
  const again = await t.call("withdraw_harness_playbook", { candidateId: playbook.id });
  assert.ok(!again.ok);
  assert.equal(again.error, "conflict");
  const { ship } = await candidateOf(second.id);
  assert.deepEqual([ship.state, ship.endedAt], ["ended", withdrawn.endedAt]);

  // A person copies the playbook, and puts the text from before back.
  const act = { candidateId: playbook.id };
  for (const id of ["mark_harness_live", "take_back_harness_text"]) {
    const refusedAgent = await t.call(id, act, agent);
    assert.ok(!refusedAgent.ok && refusedAgent.error === "forbidden", id);
  }
  assert.equal((await t.read("mark_harness_live", act)).already, false);
  const marked = (await candidateOf(second.id)).ship;
  assert.deepEqual([marked.state, marked.live.how, marked.live.endedAt], ["live", "marked", null]);
  const back = await t.read("take_back_harness_text", act);
  assert.deepEqual([back.how, back.version], ["marked", null]);
  const backPrompt = await t.read("take_back_harness_text", { candidateId: prompt.id });
  assert.deepEqual([backPrompt.kind, backPrompt.version], ["prompt", t.prompt.version + 2]);
  const missing = await t.call("approve_harness_candidate", { candidateId: run.id });
  assert.ok(!missing.ok);
  assert.equal(missing.error, "not_found");
});

test("the measurement of both parts starts over MCP and gives the numbers of the page", async () => {
  const t = await setup();
  const early = await t.call("measure_harness_parts");
  assert.ok(!early.ok);
  assert.match(early.message, /needs an improved prompt and an improved playbook/);

  for (const [part, arms] of [
    ["prompt", { baseline: "pfff", prompt: "pppf" }],
    ["playbook", { baseline: "pppf", playbook: "pppp" }],
  ] as const) {
    const { run } = await t.read("start_harness_run", { part, promptId: t.prompt.id });
    await finish(t, run.id, arms);
    const { candidates } = await t.read("get_harness_run", { runId: run.id });
    await t.read("approve_harness_candidate", { candidateId: candidates[0].id });
  }
  const before = await t.read("get_harness_shares");
  assert.deepEqual([before.result, before.canMeasure, before.maxAgentAnswers], [null, true, 240]);

  const { measurement } = await t.read("measure_harness_parts");
  assert.equal(t.queued.at(-1), measurement.id);
  const open = await t.read("get_harness_shares");
  assert.deepEqual([open.open, open.canMeasure], [{ runId: measurement.id, answers: 0 }, false]);
  const read = await t.call("get_harness_run", { runId: measurement.id });
  assert.ok(!read.ok, "a measurement is no run of a part");

  const scores = ["pfff", "pppf", "ppff", "pppp"];
  await t.db.update(harnessMeasurements).set({
    versions: VERSIONS.map((parts, index) => ({
      parts,
      scoreKey: `key-${index}`,
      reused: [],
      results: [...(scores[index] ?? "")].map((letter, at) => ({
        caseId: `c${at}`,
        result: letter === "p" ? ("pass" as const) : ("fail" as const),
      })),
    })),
  });
  await updateHarnessRun(measurement.id, { status: "completed", finishedAt: new Date() }, t.db);
  const { result, stale } = await t.read("get_harness_shares");
  assert.equal(stale, null);
  assert.deepEqual([result.cases, result.before, result.after], [4, 0.25, 1]);
  // By hand, in cases: the prompt adds (2 + 2) / 2, and the playbook (1 + 1) / 2.
  assert.deepEqual(
    result.shares.map((one: { part: string; share: number }) => [one.part, one.share]),
    [
      ["prompt", 0.5],
      ["playbook", 0.25],
    ],
  );
  assert.deepEqual(
    result.onTop.map((one: { part: string; adds: number; better: number }) => [
      one.part,
      one.adds,
      one.better,
    ]),
    [
      ["prompt", 0.5, 2],
      ["playbook", 0.25, 1],
    ],
  );
  const page = sharesView(PROJECT_ID, await loadShares(PROJECT_ID, t.db));
  assert.equal(result.summary, page.result?.summary);
  assert.equal(result.summary, "Overall score 25% to 100%: prompt +50 points, playbook +25 points");
});

test("a candidate that Ratel could not test comes with the reason and the next step, and with no score", async () => {
  const t = await setup();
  const { run } = await t.read("start_harness_run", { part: "playbook" });
  await finish(t, run.id, { baseline: "ffff", playbook: "ffff" });
  const why = "A model made up 63% of the tool answers in the test.";
  await t.db
    .update(harnessRuns)
    .set({ outcomeCode: "untested", outcomeMessage: why })
    .where(eq(harnessRuns.id, run.id));
  const read = await t.read("get_harness_run", { runId: run.id });
  assert.deepEqual([read.result, read.arms, read.run.outcome], [null, [], "untested"]);
  assert.equal(read.notTested.why, why);
  assert.equal(read.notTested.nextStep.ready, true);
  assert.equal(read.candidates[0].playbook[0].text, LESSON.text);
  assert.equal(read.candidates[0].ship.canShip, false);
  const approved = await t.call("approve_harness_candidate", {
    candidateId: read.candidates[0].id,
  });
  assert.ok(!approved.ok);
});
