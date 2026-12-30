import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { eq } from "drizzle-orm";
import { updatePrompt } from "@/lib/catalog/agent-config/queries";
import { createDrizzleDatasetStore } from "@/lib/views/evals/adapters/drizzle-dataset-store";
import { createEvalsDb, ORGANIZATION_ID, PROJECT_ID } from "@/lib/views/evals/tests/support";
import { loadHarnessCases, prepareMeasuredCases } from "../cases";
import { type HarnessEvaluator, hashOf } from "../evaluator";
import { MAX_MEASURE_ANSWERS, scoreVersions, startMeasurement } from "../measure";
import { HARNESS_METHODS } from "../methods";
import { variantText } from "../playbook";
import { getHarnessRun, listHarnessRuns, storeCandidate } from "../queries";
import { advanceHarnessRun, type HarnessDeps } from "../run";
import {
  type HarnessMeasurementRow,
  type HarnessRunRow,
  harnessArmResults,
  harnessMeasurements,
  harnessRuns,
} from "../schema";
import { loadShares } from "../shares";
import { shipHarnessCandidate, withdrawPlaybook } from "../ship";
import { startHarnessRun } from "../start";
import type { CandidateKind, CaseResult, SplitCase } from "../types";
import { variantScoreOf } from "../variant-score";
import { BASE_TEXT, freeFunds, harnessTraces, seedPrompt, seedTurns } from "./test-support";

const SUBJECT = { organizationId: ORGANIZATION_ID, projectId: PROJECT_ID };
const REWRITE = "You are a support agent. Look up the order first.";
const LESSON = "Say the date of the delivery.";
const CASES = 60;

type World = {
  /** Turns after the ones that the two runs used. */
  newer?: number;
  /** The most cases in the test set of the runs. */
  tested?: number;
};

/** Two finished runs, each with a candidate: first the prompt, then the playbook on top of it. */
async function setup({ newer = 0, tested = CASES }: World = {}) {
  const { db } = await createEvalsDb();
  const prompt = await seedPrompt(db);
  const ids = await seedTurns(
    db,
    Array.from({ length: 40 + tested }, (_, minute) => ({ session: `s${minute}`, minute })),
  );
  const datasets = createDrizzleDatasetStore(db);
  const agent = { version: "agent-1", scorers: "rules-1" };
  const asked: Array<{ text: string; ids: string[] }> = [];
  /** Which cases pass, by their place in the set: the first ones. */
  const passes = (text: string) =>
    20 + (text.includes(REWRITE) ? 25 : 0) + (text.includes(LESSON) ? 10 : 0);
  const order = new Map(ids.map((id, index) => [id, index - 40]));
  const evaluatorOf = (run: HarnessRunRow): HarnessEvaluator => ({
    kind: "sandbox",
    sandboxRuns: (count) => count,
    scoreKey: async (variant) => hashOf({ ...agent, text: variantText(run, variant) }),
    async evaluate({ cases, variant }) {
      const text = variantText(run, variant);
      asked.push({ text, ids: cases.map(({ id }) => id) });
      const scores = cases.map(({ id }) => ({
        caseId: id,
        result: (order.get(id) ?? 0) < passes(text) ? ("pass" as const) : ("fail" as const),
        reasons: [],
        output: null,
        toolCalls: null,
      }));
      return { status: "completed", score: variantScoreOf(scores, []) };
    },
  });
  const limits = { max: 1_000 };
  const start = { db, enabled: async () => true, funds: freeFunds, queue: async () => {} };
  const ship = { db, enabled: async () => true, now: () => new Date() };

  const kept = (some: readonly string[]): SplitCase[] =>
    some.map((id) => ({
      id,
      sessionId: `s${ids.indexOf(id)}`,
      failed: false,
      endedAt: new Date(0).toISOString(),
      evalCaseId: randomUUID(),
    }));
  const split = {
    seed: "s",
    train: kept(ids.slice(0, 30)),
    validation: kept(ids.slice(30, 40)),
    test: kept(ids.slice(40)),
  };
  /** A finished run with the scores of its arms, as `scoreArms` keeps them. */
  const finishedRun = async (part: CandidateKind, over: { better?: boolean } = {}) => {
    const started = await startHarnessRun(
      { subject: SUBJECT, part, promptId: prompt.id, startedBy: "user_1" },
      start,
    );
    assert.ok(started.ok, JSON.stringify(started));
    const { run } = started;
    const playbook = { items: [{ id: "a", text: LESSON, helpful: 1, harmful: 0 }] };
    const candidate = await storeCandidate(
      run,
      part === "prompt" ? "gepa" : "ace",
      part === "prompt"
        ? { kind: "prompt", text: REWRITE, summary: "" }
        : { kind: "playbook", playbook, summary: "" },
      db,
    );
    assert.ok(candidate);
    const dataset = await datasets.create({
      projectId: PROJECT_ID,
      name: `Cases ${run.id}`,
      description: "",
      query: { kind: "fixed" },
      createdBy: "user_1",
    });
    assert.ok(typeof dataset !== "string");
    const evaluator = evaluatorOf(run);
    const variants = {
      baseline: { prompt: null, playbook: null },
      [part]:
        part === "prompt"
          ? { prompt: { text: REWRITE }, playbook: null }
          : { prompt: null, playbook },
    } as const;
    for (const [arm, variant] of Object.entries(variants)) {
      const text = variantText(run, variant);
      const results: CaseResult[] = split.test.map(({ id }) => ({
        caseId: id,
        result: (order.get(id) ?? 0) < passes(text) ? "pass" : "fail",
      }));
      const passed = results.filter(({ result }) => result === "pass").length;
      await db.insert(harnessArmResults).values({
        projectId: PROJECT_ID,
        runId: run.id,
        arm: arm as CandidateKind,
        promptCandidateId: arm === "prompt" ? candidate.id : null,
        playbookCandidateId: arm === "playbook" ? candidate.id : null,
        status: "completed",
        evaluator: "sandbox",
        cases: results.length,
        passed,
        failed: results.length - passed,
        invalid: 0,
        passRate: arm !== "baseline" && over.better === false ? 0 : passed / results.length,
        caseResults: results,
        scoreKey: await evaluator.scoreKey(variant),
      });
    }
    await db
      .update(harnessRuns)
      .set({ status: "completed", evaluator: "sandbox", split, datasetId: dataset.id })
      .where(eq(harnessRuns.id, run.id));
    return { run, candidateId: candidate.id };
  };
  const shipIt = async (candidateId: string) => {
    const shipped = await shipHarnessCandidate(
      { projectId: PROJECT_ID, candidateId, actor: "user_1" },
      ship,
    );
    assert.ok(shipped.ok, JSON.stringify(shipped));
  };
  const moreTurns = () =>
    seedTurns(
      db,
      Array.from({ length: newer }, (_, index) => ({
        session: `new-${index}`,
        minute: 1_000 + index,
      })),
    );

  const deps: HarnessDeps = {
    db,
    now: () => new Date(),
    methods: HARNESS_METHODS,
    prepare: async (run) => {
      const cases = await prepareMeasuredCases(run, { db, datasets, traces: harnessTraces() });
      if (!cases.ok) return cases;
      const { datasetId } = cases;
      return { ok: true, change: { evaluator: "sandbox", datasetId, split: cases.split } };
    },
    loadCases: (run) => loadHarnessCases(run, { datasets }),
    scoreRecorded: async () => assert.fail("a measurement trains nothing"),
    evaluate: async () => assert.fail("a measurement trains nothing"),
    complete: async () => assert.fail("a measurement trains nothing"),
    scoreArms: async () => assert.fail("a measurement has no arms"),
    scoreVersions: (run, cases) =>
      scoreVersions(run, cases, {
        db,
        evaluator: evaluatorOf(run),
        runsToday: async () => 0,
        limits: {
          check: async (_subject, name, { current, amount = 1 }) =>
            current + amount <= limits.max
              ? { ok: true }
              : { ok: false, limit: name, max: limits.max, current, message: "Too many." },
        },
      }),
  };
  const measure = () => startMeasurement({ subject: SUBJECT, startedBy: "user_1" }, start);
  const measured = async () => {
    const started = await measure();
    assert.ok(started.ok, JSON.stringify(started));
    await advanceHarnessRun(PROJECT_ID, started.run.id, deps);
    const run = await getHarnessRun(PROJECT_ID, started.run.id, db);
    const [row]: HarnessMeasurementRow[] = await db
      .select()
      .from(harnessMeasurements)
      .where(eq(harnessMeasurements.runId, started.run.id));
    assert.ok(run && row);
    return { run, row };
  };
  const shares = () => loadShares(PROJECT_ID, db);
  /** Both parts live, as a person ships them one after the other. */
  const bothLive = async () => {
    const one = await finishedRun("prompt");
    await shipIt(one.candidateId);
    const two = await finishedRun("playbook");
    await shipIt(two.candidateId);
    return { prompt: one, playbook: two };
  };
  return {
    db,
    prompt,
    ids,
    split,
    asked,
    agent,
    limits,
    ship,
    finishedRun,
    shipIt,
    moreTurns,
    measure,
    measured,
    shares,
    bothLive,
  };
}

const near = (actual: number | undefined, expected: number) =>
  assert.ok(actual !== undefined && Math.abs(actual - expected) < 1e-9, `${actual} ≠ ${expected}`);

test("the four versions get scores on the same 60 cases, and the same scores are not paid again", async () => {
  const t = await setup();
  const { prompt } = await t.bothLive();
  const { run, row } = await t.measured();
  assert.deepEqual([run.kind, run.status, run.outcomeCode], ["measurement", "completed", null]);

  const test60 = t.split.test.map(({ id }) => id).sort();
  assert.deepEqual(
    row.versions.map(({ parts }) => parts),
    [[], ["prompt"], ["playbook"], ["prompt", "playbook"]],
  );
  for (const { results } of row.versions) {
    assert.deepEqual(results?.map(({ caseId }) => caseId).sort(), test60);
  }
  assert.equal(row.originalText, BASE_TEXT, "the prompt from before Harness");
  // Of the four, only the old prompt with the playbook ran in no arm.
  assert.deepEqual(
    row.versions.map(({ reused }) => reused.length),
    [60, 60, 0, 60],
  );
  assert.equal(t.asked.length, 1);
  assert.deepEqual(t.asked[0]?.ids.toSorted(), test60);
  assert.ok(t.asked[0]?.text.startsWith(BASE_TEXT) && t.asked[0].text.includes(LESSON));

  // 20, 45, 30 and 55 of 60.
  const { result, stale, open } = await t.shares();
  assert.ok(result);
  assert.deepEqual([stale, open], [null, null]);
  near(result.before, 20 / 60);
  near(result.after, 55 / 60);
  near(result.shares[0]?.change, 25 / 60);
  near(result.shares[1]?.change, 10 / 60);
  assert.deepEqual(
    result.versions.map(({ passed, scored }) => [passed, scored]),
    [
      [20, 60],
      [45, 60],
      [30, 60],
      [55, 60],
    ],
  );
  const listed = await listHarnessRuns(PROJECT_ID, 10, t.db);
  assert.equal(listed.length, 2, "a measurement is no run of a part");
  assert.ok(listed.some(({ id }) => id === prompt.run.id));

  // A second measurement asks for nothing.
  await t.measured();
  assert.equal(t.asked.length, 1);
});

test("a score with other scorers, another agent or an unreliable run is not used again", async () => {
  for (const change of [
    (t: Awaited<ReturnType<typeof setup>>) => {
      t.agent.scorers = "rules-2";
    },
    (t: Awaited<ReturnType<typeof setup>>) => {
      t.agent.version = "agent-2";
    },
    (t: Awaited<ReturnType<typeof setup>>) =>
      t.db.update(harnessRuns).set({ outcomeCode: "unreliable" }),
  ]) {
    const t = await setup({ tested: 10 });
    await t.bothLive();
    await change(t);
    const { row } = await t.measured();
    assert.deepEqual(
      row.versions.map(({ reused }) => reused.length),
      [0, 0, 0, 0],
    );
    assert.equal(t.asked.length, 4);
  }
});

test("newer turns fill a small test set, and no case is from a session that a training used", async () => {
  const t = await setup({ tested: 10, newer: 30 });
  await t.bothLive();
  await t.moreTurns();
  const { run, row } = await t.measured();
  assert.equal(run.split?.test.length, 40);
  const learned = new Set(
    [...t.split.train, ...t.split.validation].map(({ sessionId }) => sessionId),
  );
  assert.ok(run.split?.test.every(({ sessionId }) => !learned.has(sessionId)));
  assert.deepEqual([run.split?.train, run.split?.validation], [[], []]);
  assert.ok(
    run.split?.test.every(({ evalCaseId }) => evalCaseId),
    "each case is frozen",
  );
  assert.deepEqual(
    row.versions.map(({ reused }) => reused.length),
    [10, 10, 0, 10],
    "only the missing cases are scored",
  );
  assert.deepEqual(
    t.asked.map(({ ids }) => ids.length),
    [30, 30, 40, 30],
  );
});

test("a measurement needs both parts, and one part alone shows its gain", async () => {
  const t = await setup({ tested: 10 });
  const none = await t.measure();
  assert.ok(!none.ok && none.code === "not_ready");
  assert.match(none.message, /the prompt and the playbook/);
  assert.equal((await t.shares()).canMeasure, false);

  const { candidateId } = await t.finishedRun("prompt");
  await t.shipIt(candidateId);
  const one = await t.measure();
  assert.ok(!one.ok && /No run improved the playbook/.test(one.message), JSON.stringify(one));
  const { gains, result, canMeasure } = await t.shares();
  assert.deepEqual([result, canMeasure], [null, false]);
  assert.deepEqual(
    gains.map(({ part }) => part),
    ["prompt"],
  );

  // A playbook that did not help is not an improved version.
  await t.finishedRun("playbook", { better: false });
  assert.equal((await t.shares()).canMeasure, false);
});

test("the values are out of date when a part changes later", async () => {
  const t = await setup();
  const { playbook } = await t.bothLive();
  await t.measured();
  assert.equal((await t.shares()).stale, null);
  const withdrawn = await withdrawPlaybook(
    { projectId: PROJECT_ID, candidateId: playbook.candidateId },
    t.ship,
  );
  assert.ok(withdrawn.ok);
  assert.equal((await t.shares()).stale, "playbook");
  await t.shipIt(playbook.candidateId);
  assert.equal((await t.shares()).stale, null);
  await updatePrompt(PROJECT_ID, t.prompt.id, undefined, { text: "Another prompt." }, t.db);
  assert.equal((await t.shares()).stale, "prompt");
});

test("the four versions must fit in the daily sandbox runs, or none starts", async () => {
  const t = await setup();
  await t.bothLive();
  t.agent.scorers = "rules-2";
  t.limits.max = MAX_MEASURE_ANSWERS - 1;
  const { run } = await t.measured();
  assert.deepEqual([run.status, run.outcomeCode], ["refused", "limit_reached"]);
  assert.match(run.outcomeMessage ?? "", /The four versions need 240 sandbox runs/);
  assert.equal(t.asked.length, 0);
  assert.equal((await t.shares()).problem, run.outcomeMessage);
});

test("a measurement and a run of a part never go on at the same time", async () => {
  const t = await setup();
  await t.bothLive();
  assert.ok((await t.measure()).ok);
  assert.ok((await t.shares()).open);
  const again = await t.measure();
  assert.ok(!again.ok && again.code === "already_running");
  const run = await startHarnessRun(
    { subject: SUBJECT, part: "prompt", promptId: t.prompt.id, startedBy: "user_1" },
    { db: t.db, enabled: async () => true, funds: freeFunds, queue: async () => {} },
  );
  assert.ok(!run.ok && /A measurement of both parts goes on/.test(run.message));
});
