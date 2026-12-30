import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { eq } from "drizzle-orm";
import { traceTurns } from "@/lib/ledger/schema";
import { createDrizzleDatasetStore } from "@/lib/views/evals/adapters/drizzle-dataset-store";
import { createEvalsDb, ORGANIZATION_ID, PROJECT_ID } from "@/lib/views/evals/tests/support";
import { sandboxes, sandboxRuns, sandboxVersions } from "@/lib/views/sandboxes/schema";
import { loadHarnessCases, prepareCases } from "../cases";
import { getHarnessRun, insertHarnessRun, updateHarnessRun } from "../queries";
import { HARNESS_ACTOR } from "../types";
import { BASE_TEXT, harnessTraces, seedPrompt, seedTurns } from "./test-support";

const TURNS = Array.from({ length: 40 }, (_, minute) => ({
  session: `s${Math.floor(minute / 2)}`,
  minute,
  failed: minute === 0,
}));

async function setup(over: Parameters<typeof harnessTraces>[0] = {}) {
  const { db } = await createEvalsDb();
  const prompt = await seedPrompt(db);
  const deps = { db, datasets: createDrizzleDatasetStore(db), traces: harnessTraces(over) };
  const newRun = (splitFrom: string | null = null, startedBy = "user_1") =>
    insertHarnessRun(
      {
        projectId: PROJECT_ID,
        organizationId: ORGANIZATION_ID,
        promptId: prompt.id,
        promptName: "support",
        baseVersionId: prompt.versionId,
        baseVersion: prompt.version,
        baseText: BASE_TEXT,
        methods: ["gepa"],
        seed: "seed",
        splitFrom,
        startedBy,
      },
      db,
    );
  return { db, deps, newRun };
}

test("the newest turns become frozen cases, and a later run uses the same split", async () => {
  const t = await setup();
  const turnIds = await seedTurns(t.db, TURNS);
  const run = await t.newRun();
  const prepared = await prepareCases(run, t.deps);
  assert.ok(prepared.ok && prepared.datasetId);
  await updateHarnessRun(run.id, { datasetId: prepared.datasetId, split: prepared.split }, t.db);
  const stored = await getHarnessRun(PROJECT_ID, run.id, t.db);
  assert.ok(stored);
  const cases = await loadHarnessCases(stored, t.deps);
  assert.deepEqual(
    [...cases.train, ...cases.validation, ...cases.test].map(({ id }) => id).sort(),
    [...turnIds].sort(),
  );
  assert.deepEqual(
    cases.test.map(({ id }) => id),
    turnIds.slice(-24),
    "the newest sessions",
  );
  for (const one of cases.test) {
    assert.deepEqual(one.content?.input, { message: `Where is the order of ${one.id}?` });
    assert.ok(one.evalCaseId);
  }
  assert.equal([...cases.train, ...cases.validation].filter(({ failed }) => failed).length, 1);

  await seedTurns(t.db, [{ session: "later", minute: 100 }]);
  const later = await prepareCases(await t.newRun(run.id), t.deps);
  assert.deepEqual(later, prepared);
  assert.equal((await t.deps.datasets.list(PROJECT_ID)).length, 1);
});

test("a round that Ratel starts learns from the days of the drop, a round of a person from all", async () => {
  const t = await setup();
  const turnIds = await seedTurns(
    t.db,
    Array.from({ length: 140 }, (_, minute) => ({ session: `s${minute}`, minute })),
  );
  // The last 50 turns are of the last days, and the others are a month old.
  const day = 86_400_000;
  for (const [index, id] of turnIds.entries()) {
    const endedAt = new Date(Date.now() - (index < 90 ? 30 * day : 5 * day) + index * 60_000);
    await t.db.update(traceTurns).set({ endedAt }).where(eq(traceTurns.id, id));
  }
  const drop = new Set(turnIds.slice(90));
  const learnedOf = async (actor: string) => {
    const prepared = await prepareCases(await t.newRun(null, actor), t.deps);
    assert.ok(prepared.ok);
    return [...prepared.split.train, ...prepared.split.validation];
  };
  const own = await learnedOf(HARNESS_ACTOR);
  assert.equal(own.length, 20);
  assert.ok(own.every(({ id }) => drop.has(id)));
  assert.ok((await learnedOf("user_1")).every(({ id }) => !drop.has(id)));
});

test("without consent a case has no text, and nothing is frozen", async () => {
  const t = await setup({
    readContent: async () => false,
    loadTurn: async () => {
      throw new Error("captured text is read without consent");
    },
  });
  await seedTurns(t.db, TURNS);
  const prepared = await prepareCases(await t.newRun(), t.deps);
  assert.ok(prepared.ok);
  assert.equal(prepared.datasetId, null);
  const cases = await loadHarnessCases({ projectId: PROJECT_ID, ...prepared }, t.deps);
  assert.ok(cases.train.every(({ content, recordedOutput }) => !content && !recordedOutput));
  assert.equal((await t.deps.datasets.list(PROJECT_ID)).length, 0);
});

test("the runs of a sandbox are no cases, and too few cases freeze nothing", async () => {
  const t = await setup();
  await seedTurns(
    t.db,
    TURNS.slice(0, 14).map((turn) => ({
      ...turn,
      session: `s${turn.minute}`,
      traceId: `t${turn.minute}`,
    })),
  );
  const [sandbox] = await t.db
    .insert(sandboxes)
    .values({ projectId: PROJECT_ID, name: "support-demo" })
    .returning();
  const [version] = await t.db
    .insert(sandboxVersions)
    .values({
      projectId: PROJECT_ID,
      sandboxId: sandbox.id,
      status: "ready",
      config: {},
      bundleSha256: "d",
      bundleBytes: 1,
    })
    .returning();
  await t.db.insert(sandboxRuns).values(
    ["t0", "t1"].map((traceId) => ({
      projectId: PROJECT_ID,
      versionId: version.id,
      runInput: {},
      traceId,
      tokenHash: randomUUID(),
      timeoutS: 60,
      requestedBy: "eval_trial:1",
    })),
  );
  const prepared = await prepareCases(await t.newRun(), t.deps);
  assert.ok(!prepared.ok);
  assert.equal(prepared.code, "too_few_cases");
  assert.match(prepared.message, /has 12 unread cases/);
  assert.equal((await t.deps.datasets.list(PROJECT_ID)).length, 0);
});
