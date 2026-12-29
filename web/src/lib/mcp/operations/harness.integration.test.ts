import assert from "node:assert/strict";
import { test } from "node:test";
import type { McpAuthContext } from "@/lib/mcp/auth";
import { dispatchOperation } from "@/lib/mcp/dispatch";
import { harnessOperations } from "@/lib/mcp/operations/harness";
import { buildRegistry } from "@/lib/mcp/registry";
import { createEvalsDb, ORGANIZATION_ID, PROJECT_ID } from "@/lib/views/evals/tests/support";
import { HARNESS_METHODS } from "@/lib/views/harness/methods";
import { storeCandidate, updateHarnessRun } from "@/lib/views/harness/queries";
import { harnessArmResults, harnessRuns } from "@/lib/views/harness/schema";
import { BASE_TEXT, seedPrompt } from "@/lib/views/harness/tests/test-support";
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
  const registry = buildRegistry(
    harnessOperations({
      db: () => db,
      enabled: async () => enabled,
      start: () => ({
        db,
        enabled: async () => enabled,
        methods: HARNESS_METHODS,
        queue: async (_projectId, runId) => queued.push(runId),
      }),
      track: () => ({ db, now: () => new Date(), scores: async () => LIVE }),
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
  return { db, prompt, queued, call, read };
}

type T = Awaited<ReturnType<typeof setup>>;

/** Gives the run its candidates and these arms, one letter for each case: p(ass) or f(ail). */
async function finish({ db }: T, runId: string, arms: Partial<Record<ArmName, string>>) {
  const run = await updateHarnessRun(runId, { status: "scoring" }, db);
  const prompt = await storeCandidate(
    run,
    "gepa",
    { kind: "prompt", text: REWRITE, summary: "Looks up the order." },
    db,
  );
  const playbook = await storeCandidate(
    run,
    "ace",
    { kind: "playbook", playbook: { items: [LESSON] }, summary: "One lesson." },
    db,
  );
  for (const [arm, results] of Object.entries(arms) as Array<[ArmName, string]>) {
    const caseResults = [...results].map(
      (letter, at): CaseResult => ({ caseId: `c${at}`, result: letter === "p" ? "pass" : "fail" }),
    );
    const passed = caseResults.filter(({ result }) => result === "pass").length;
    await db.insert(harnessArmResults).values({
      projectId: PROJECT_ID,
      runId,
      arm,
      promptCandidateId: arm === "prompt" || arm === "both" ? prompt?.id : null,
      playbookCandidateId: arm === "playbook" || arm === "both" ? playbook?.id : null,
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

test("a run starts over MCP, is in the list, and is read with its arms, candidates and shares", async () => {
  const t = await setup();
  const { run } = await t.read("start_harness_run", {
    methods: ["gepa", "ace"],
    promptId: t.prompt.id,
  });
  assert.deepEqual(t.queued, [run.id]);
  assert.deepEqual([run.status, run.startedBy], ["queued", "mcp:key:key-1"]);
  const open = await t.read("get_harness_run", { runId: run.id });
  assert.deepEqual([open.arms, open.candidates, open.contribution], [[], [], null]);

  await finish(t, run.id, { both: "pppf", playbook: "pfpf", prompt: "fppf", baseline: "pfff" });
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
      ["playbook", 0.5],
      ["both", 0.75],
    ],
  );
  const [baseline, prompt] = ended.arms;
  assert.ok(baseline.interval.low < 0.25 && baseline.interval.high > 0.25);
  assert.equal(baseline.changed, null);
  assert.deepEqual(prompt.changed, { better: ["c1", "c2"], worse: ["c0"] });
  assert.deepEqual(
    [ended.contribution.cases, ended.contribution.prompt.share, ended.contribution.playbook.share],
    [4, 0.25, 0.25],
  );
  assert.equal(ended.baseText, BASE_TEXT);
  assert.deepEqual(
    ended.candidates.map((one: { text: string; playbook: unknown }) => [one.text, one.playbook]),
    [
      [REWRITE, null],
      [null, [LESSON]],
    ],
  );
});

test("a run with an arm missing has no shares", async () => {
  const t = await setup();
  const { run } = await t.read("start_harness_run", { methods: ["ace"], promptId: t.prompt.id });
  await finish(t, run.id, { baseline: "ff", playbook: "pp" });
  assert.equal((await t.read("get_harness_run", { runId: run.id })).contribution, null);
});

test("without the project's consent a key reads the numbers and none of the learned text", async () => {
  const t = await setup({ optIn: false });
  const { run } = await t.read("start_harness_run", {
    methods: ["gepa", "ace"],
    promptId: t.prompt.id,
  });
  await finish(t, run.id, { baseline: "f", prompt: "p", playbook: "p", both: "p" });
  const ended = await t.read("get_harness_run", { runId: run.id });
  assert.equal(ended.contentWithheld, true);
  assert.equal(ended.arms.length, 4);
  assert.deepEqual(
    ended.candidates.map((one: { lessons: number | null }) => one.lessons),
    [null, 1],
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
  const noPrompt = await errorOf(t.call("start_harness_run", { methods: ["gepa"] }));
  assert.equal(noPrompt.error, "invalid_params");
  assert.match(noPrompt.message, /Add the prompt of the agent to the Catalog first/);
  const { run } = await t.read("start_harness_run", { methods: ["ace"] });
  assert.equal(run.prompt, null);
  assert.equal(
    (await errorOf(t.call("start_harness_run", { methods: ["ace"] }))).error,
    "conflict",
  );
  assert.equal(
    (await errorOf(t.call("get_harness_run", { runId: t.prompt.id }))).error,
    "not_found",
  );

  const off = await setup({ enabled: false });
  for (const [id, params] of [
    ["start_harness_run", { methods: ["ace"] }],
    ["list_harness_runs", {}],
    ["get_harness_run", { runId: run.id }],
    ["approve_harness_candidate", { candidateId: run.id }],
    ["withdraw_harness_playbook", { candidateId: run.id }],
  ] as const) {
    assert.equal((await errorOf(off.call(id, params))).error, "forbidden", id);
  }
  assert.equal((await off.db.select().from(harnessRuns)).length, 0);
});

test("a candidate is approved and shipped over MCP, but not by the project agent", async () => {
  const t = await setup();
  const { run } = await t.read("start_harness_run", {
    methods: ["gepa", "ace"],
    promptId: t.prompt.id,
  });
  await finish(t, run.id, { baseline: "f", prompt: "p", playbook: "p", both: "p" });
  const before = await t.read("get_harness_run", { runId: run.id });
  const [prompt, playbook] = before.candidates;
  assert.deepEqual([prompt.ship.state, playbook.ship.state], ["ready", "ready"]);
  assert.match(playbook.playbookMarkdown, /^## Playbook[\s\S]*- Say the date\./);

  const agent: McpAuthContext = { kind: "project-agent", projectId: PROJECT_ID } as McpAuthContext;
  const refused = await t.call("approve_harness_candidate", { candidateId: playbook.id }, agent);
  assert.ok(!refused.ok);
  assert.equal(refused.error, "forbidden");

  for (const [{ id }, kind, version] of [
    [prompt, "prompt", t.prompt.version + 1],
    [playbook, "playbook", 1],
  ] as const) {
    const shipped = await t.read("approve_harness_candidate", { candidateId: id });
    assert.deepEqual([shipped.kind, shipped.version, shipped.already], [kind, version, false]);
    assert.equal((await t.read("approve_harness_candidate", { candidateId: id })).already, true);
  }
  const after = await t.read("get_harness_run", { runId: run.id });
  assert.deepEqual(
    after.candidates.map((one: { ship: { state: string } }) => one.ship.state),
    ["live", "live"],
  );
  assert.equal(before.live, null);
  assert.deepEqual(
    [after.live.arm, after.live.verdict, after.live.predicted, after.live.runsAfterShip],
    ["both", "better", { before: 0, after: 1 }, 30],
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
  const ended = await t.read("get_harness_run", { runId: run.id });
  assert.deepEqual(
    [ended.candidates[1].ship.state, ended.candidates[1].ship.endedAt],
    ["ended", withdrawn.endedAt],
  );
  const missing = await t.call("approve_harness_candidate", { candidateId: run.id });
  assert.ok(!missing.ok);
  assert.equal(missing.error, "not_found");
});
