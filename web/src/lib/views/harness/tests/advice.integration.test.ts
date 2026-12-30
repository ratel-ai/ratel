import assert from "node:assert/strict";
import { test } from "node:test";
import { updatePrompt } from "@/lib/catalog/agent-config/queries";
import type { TurnCost } from "@/lib/readings/trace-signals/outcomes/turn-cost";
import { createEvalsDb, ORGANIZATION_ID, PROJECT_ID } from "@/lib/views/evals/tests/support";
import { type AdviceDeps, loadRunAdvice, NEW_FAILED_TURNS } from "../advice";
import { insertHarnessRun, storeCandidate, updateHarnessRun } from "../queries";
import type { HarnessRunRow } from "../schema";
import type { CandidateKind } from "../types";
import { BASE_TEXT, seedPrompt, seedTurns } from "./test-support";

const REWRITE = "You are a support agent. Look up the order first.";
const LESSON = { id: "ace-1", text: "Say the delivery date.", helpful: 3, harmful: 0 };
/** Before the turns of `seedTurns`. */
const RUN_AT = new Date(Date.UTC(2026, 9, 31));

async function setup() {
  const { db } = await createEvalsDb();
  const prompt = await seedPrompt(db);
  const costs = new Map<string, TurnCost>();
  const deps: AdviceDeps = { db, costs: async () => costs };
  type Over = {
    status?: HarnessRunRow["status"];
    promptId?: null;
    part?: CandidateKind;
    basePlaybookVersion?: number;
  };
  let runs = 0;
  const run = (over: Over = {}) =>
    insertHarnessRun(
      {
        projectId: PROJECT_ID,
        organizationId: ORGANIZATION_ID,
        ...(over.promptId === null
          ? { baseText: "" }
          : {
              promptId: prompt.id,
              promptName: "support",
              baseVersionId: prompt.versionId,
              baseVersion: prompt.version,
              baseText: BASE_TEXT,
            }),
        part: over.part ?? "prompt",
        methods: [over.part === "playbook" ? "ace" : "gepa"],
        ...(over.basePlaybookVersion
          ? {
              basePlaybook: { items: [LESSON] },
              basePlaybookVersion: over.basePlaybookVersion,
            }
          : {}),
        seed: "seed",
        startedBy: "user_1",
        // A later run is newer.
        createdAt: new Date(RUN_AT.getTime() + runs++),
      },
      db,
    ).then((row) => updateHarnessRun(row.id, { status: over.status ?? "completed" }, db));
  const publish = (text: string) => updatePrompt(PROJECT_ID, prompt.id, undefined, { text }, db);
  let minute = 0;
  const fail = (count: number, failed = true) =>
    seedTurns(
      db,
      Array.from({ length: count }, () => {
        minute += 1;
        return { session: `s${minute}`, minute, failed };
      }),
    );
  const both = () => loadRunAdvice(PROJECT_ID, deps);
  const advice = async (part: CandidateKind = "prompt") => {
    const { parts, ...cost } = await both();
    return { ...parts[part], ...cost };
  };
  return { db, deps, costs, run, publish, fail, advice };
}

test("without a run that learned, the advice says so", async () => {
  const t = await setup();
  assert.equal((await t.advice()).state, "no_run");
  await t.run({ status: "refused" });
  await t.run({ status: "failed" });
  assert.deepEqual((await t.advice()).state, "no_run");
});

test("20 new failed turns make a new run worth it, and turns that worked do not count", async () => {
  const t = await setup();
  await t.run();
  await t.fail(NEW_FAILED_TURNS - 1);
  await t.fail(5, false);
  const before = await t.advice();
  assert.equal(before.state, "wait");
  assert.match(before.reason, /The prompt is the same, and only 19 turns failed .* Wait for 20/);
  await t.fail(1);
  const after = await t.advice();
  assert.deepEqual(
    [after.state, after.reason],
    ["worth_it", "20 turns failed since the last run of the prompt."],
  );
});

test("a changed prompt makes a new run worth it", async () => {
  const t = await setup();
  await t.run();
  await t.publish("You are a support agent. Be brief.");
  const { state, reason } = await t.advice();
  assert.deepEqual([state, reason], ["worth_it", "The prompt support changed since its last run."]);
});

test("the prompt that the run itself wrote is not a change", async () => {
  const t = await setup();
  const run = await t.run();
  await storeCandidate(run, "gepa", { kind: "prompt", text: REWRITE, summary: "" }, t.db);
  await t.publish(REWRITE);
  assert.equal((await t.advice()).state, "wait");
});

test("each part counts from its own last run, and a run of one part is no run of the other", async () => {
  const t = await setup();
  await t.run();
  assert.equal((await t.advice()).state, "wait");
  assert.deepEqual(
    [(await t.advice("playbook")).state, (await t.advice("playbook")).reason],
    ["no_run", "No run has improved the playbook yet."],
  );
  await t.run({ part: "playbook" });
  await t.fail(NEW_FAILED_TURNS);
  assert.match((await t.advice("playbook")).reason, /20 turns failed .* of the playbook\./);
});

test("a change of the other part makes a new run worth it", async () => {
  const t = await setup();
  const prompt = await t.run();
  await t.run({ part: "playbook" });
  assert.equal((await t.advice("playbook")).state, "wait");
  // The text comes from Harness: no change for the prompt, but one for the lessons on top of it.
  await storeCandidate(prompt, "gepa", { kind: "prompt", text: REWRITE, summary: "" }, t.db);
  await t.publish(REWRITE);
  assert.equal((await t.advice()).state, "wait");
  const { state, reason } = await t.advice("playbook");
  assert.deepEqual(
    [state, reason],
    ["worth_it", "The live prompt changed since the last run of the playbook."],
  );
  // The last prompt run had a playbook that is not live any more.
  await t.run({ basePlaybookVersion: 1 });
  assert.match((await t.advice()).reason, /changed since/);
});

test("an open run says to wait, and a run with no Catalog prompt does not speak of one", async () => {
  const t = await setup();
  await t.run({ promptId: null });
  assert.match((await t.advice()).reason, /^Only 0 turns failed/);
  await t.fail(NEW_FAILED_TURNS);
  await t.run({ status: "training" });
  assert.match((await t.advice()).reason, /A run goes on now/);
});

test("the most that a run costs is the mean of the priced turns, and unknown is never 0", async () => {
  const t = await setup();
  const none = await t.advice();
  assert.equal(none.maxCostUsd, null);
  assert.match(none.cost, /not known/);
  assert.match(none.measureCost, /not known/);
  const cost = (costUsd: number | null, priced = true): TurnCost => ({
    costUsd,
    tokens: 1,
    priced,
    source: "events",
  });
  t.costs.set("a", cost(null)).set("b", cost(5, false)).set("c", cost(0));
  assert.equal((await t.advice()).maxCostUsd, null, "a partial cost is not a cost");
  t.costs.set("d", cost(0.01)).set("e", cost(0.03));
  const known = await t.advice();
  assert.equal(known.maxCostUsd?.toFixed(2), "3.60");
  assert.match(known.cost, /about \$3\.60 at most: 180 answers at \$0\.02/);
  // A measurement scores four versions, so its dialog has a number of its own.
  assert.match(known.measureCost, /about \$4\.80 at most: 240 answers at \$0\.02/);
  assert.doesNotMatch(known.measureCost, /180/);
  t.deps.costs = async () => {
    throw new Error("the store is down");
  };
  assert.match((await t.advice()).cost, /not known: the trace costs could not be read/);
});
