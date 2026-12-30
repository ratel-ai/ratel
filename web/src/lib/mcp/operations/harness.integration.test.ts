import assert from "node:assert/strict";
import { test } from "node:test";
import type { McpAuthContext } from "@/lib/mcp/auth";
import { dispatchOperation } from "@/lib/mcp/dispatch";
import { harnessOperations } from "@/lib/mcp/operations/harness";
import { buildRegistry } from "@/lib/mcp/registry";
import { createEvalsDb, ORGANIZATION_ID, PROJECT_ID } from "@/lib/views/evals/tests/support";
import { type AdviceDeps, loadRunAdvice } from "@/lib/views/harness/advice";
import { loadAgentMap, type MapDeps } from "@/lib/views/harness/map-load";
import { VERSIONS } from "@/lib/views/harness/measure";
import { storeCandidate, updateHarnessRun } from "@/lib/views/harness/queries";
import { harnessArmResults, harnessMeasurements, harnessRuns } from "@/lib/views/harness/schema";
import { loadShares } from "@/lib/views/harness/shares";
import { sharesView } from "@/lib/views/harness/shares-view";
import { BASE_TEXT, seedPrompt, seedTurns } from "@/lib/views/harness/tests/test-support";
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

async function setup({ enabled = true, optIn = true } = {}) {
  const { db } = await createEvalsDb();
  const prompt = await seedPrompt(db);
  const queued: string[] = [];
  const mayReads: boolean[] = [];
  const adviceDeps: AdviceDeps = {
    db,
    costs: async (_projectId, ids) =>
      new Map(ids.map((id) => [id, { costUsd: 0.02, tokens: 10, priced: true, source: "events" }])),
  };
  const mapDeps: MapDeps = {
    db,
    now: () => new Date(),
    telemetry: async () => ({ traces: [], scored: null }),
    fixes: async (_projectId, mayRead) => {
      mayReads.push(mayRead);
      return null;
    },
  };
  const registry = buildRegistry(
    harnessOperations({
      db: () => db,
      enabled: async () => enabled,
      start: () => ({
        db,
        enabled: async () => enabled,
        queue: async (_projectId, runId) => queued.push(runId),
      }),
      track: () => ({ db, now: () => new Date(), scores: async () => LIVE }),
      advice: () => adviceDeps,
      map: () => mapDeps,
      ship: () => ({ db, enabled: async () => enabled, now: () => new Date() }),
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
    dispatchOperation(id, params, { registry, auth: as });
  const read = async (id: string, params: Record<string, unknown> = {}) => {
    const answer = await call(id, params);
    assert.ok(answer.ok, JSON.stringify(answer));
    // biome-ignore lint/suspicious/noExplicitAny: the JSON that a client reads
    return answer.data as any;
  };
  return { db, prompt, queued, adviceDeps, mapDeps, mayReads, call, read };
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
    ["get_harness_map", {}],
    ["get_harness_run", { runId: run.id }],
    ["approve_harness_candidate", { candidateId: run.id }],
    ["withdraw_harness_playbook", { candidateId: run.id }],
  ] as const) {
    assert.equal((await errorOf(off.call(id, params))).error, "forbidden", id);
  }
  assert.equal((await off.db.select().from(harnessRuns)).length, 0);
});

test("the list says if a new run is worth its cost, as the page does", async () => {
  const t = await setup();
  const advice = async () => {
    const { newRun } = await t.read("list_harness_runs");
    assert.deepEqual(newRun, await loadRunAdvice(PROJECT_ID, t.adviceDeps));
    return newRun;
  };
  const before = await advice();
  assert.deepEqual(
    [before.parts.prompt.state, before.parts.playbook.state, before.maxCostUsd],
    ["no_run", "no_run", null],
  );
  await t.read("start_harness_run", { part: "prompt", promptId: t.prompt.id });
  await seedTurns(t.db, [{ session: "s", minute: 1 }]);
  const open = await advice();
  assert.equal(open.parts.prompt.state, "wait");
  assert.equal(open.maxCostUsd?.toFixed(2), "3.60");
  assert.equal(t.queued.length, 1, "to read the advice starts nothing");
});

test("the map has the parts and suggestions of the page, until the candidate ships", async () => {
  const t = await setup();
  const { run } = await t.read("start_harness_run", { part: "prompt", promptId: t.prompt.id });
  await finish(t, run.id, { baseline: "fffffffpp", prompt: "ppppppppp" });
  const map = await t.read("get_harness_map");
  assert.deepEqual(map, await loadAgentMap(PROJECT_ID, { mayRead: true }, t.mapDeps));
  const { ready } = map;
  assert.ok(ready);
  assert.equal(ready.runId, run.id);
  assert.deepEqual(
    map.parts.map((one: { id: string; suggestions: unknown[] }) => [
      one.id,
      one.suggestions.length,
    ]),
    [
      ["prompt", 1],
      ["playbook", 0],
      ["skills", 0],
      ["llm", 0],
      ["tools", 0],
      ["calls", 0],
    ],
  );
  await t.read("approve_harness_candidate", { candidateId: ready.candidateId });
  assert.equal((await t.read("get_harness_map")).ready, null);

  const closed = await setup({ optIn: false });
  await closed.read("get_harness_map");
  assert.deepEqual(closed.mayReads, [false], "names from captured text follow the consent");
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
  const after = await t.read("get_harness_run", { runId: second.id });
  assert.equal(after.candidates[0].ship.state, "live");
  assert.deepEqual(
    [after.live.arm, after.live.verdict, after.live.predicted, after.live.runsAfterShip],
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
