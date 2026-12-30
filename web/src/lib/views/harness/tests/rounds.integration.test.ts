import assert from "node:assert/strict";
import { test } from "node:test";
import { updatePrompt } from "@/lib/catalog/agent-config/queries";
import { createDrizzleDatasetStore } from "@/lib/views/evals/adapters/drizzle-dataset-store";
import { createEvalsDb, ORGANIZATION_ID, PROJECT_ID } from "@/lib/views/evals/tests/support";
import { scoreArms } from "../arms";
import { loadHarnessCases, prepareCases } from "../cases";
import type { HarnessEvaluator } from "../evaluator";
import { candidatesOf, getHarnessRun } from "../queries";
import { advanceHarnessRun, type HarnessDeps } from "../run";
import { type HarnessRunRow, harnessHardCases, harnessReadPoints } from "../schema";
import { shipHarnessCandidate, withdrawPlaybook } from "../ship";
import { MAX_SAVED_CASES } from "../split";
import { startHarnessRun } from "../start";
import { MAX_ERRORS } from "../train";
import type { HarnessTrainer, Proposal } from "../trainer";
import type { CandidateKind, HarnessCase, HarnessVariant, StoredSplit } from "../types";
import { variantScoreOf } from "../variant-score";
import {
  BASE_TEXT,
  dummyTrainer,
  freeFunds,
  harnessTraces,
  methodsWith,
  type SeedTurn,
  seedPrompt,
  seedTurns,
  unseen,
} from "./test-support";

/** Rounds of a part, one after another, on real cases. Only the agent and the method are fakes. */

async function setup() {
  const { db } = await createEvalsDb();
  const prompt = await seedPrompt(db);
  const datasets = createDrizzleDatasetStore(db);
  const saw = unseen();
  /** What the next round does. */
  const next = { breaks: false, hasModel: true, text: `${BASE_TEXT} Look up the order.` };
  const lesson = { id: "a", text: "Look up the order.", helpful: 0, harmful: 0 };
  const trainer = (kind: CandidateKind): HarnessTrainer => ({
    method: kind === "prompt" ? "gepa" : "ace",
    kind,
    setup: () => null,
    async propose(state, context) {
      if (next.breaks) throw new Error("the method broke");
      if (!next.hasModel) return { next: "end", state, reason: "No model." };
      const proposal: Proposal =
        kind === "prompt"
          ? { kind, text: next.text }
          : { kind, playbook: { items: [{ ...lesson, text: next.text }] } };
      return dummyTrainer("gepa", proposal, saw).propose(null, context);
    },
  });
  /** The agent as it is fails each case, and a candidate passes each one. */
  const scoreOf = (cases: readonly HarnessCase[], { prompt: text, playbook }: HarnessVariant) =>
    variantScoreOf(
      cases.map(({ id }) => ({
        caseId: id,
        result: text || playbook ? "pass" : "fail",
        reasons: [],
        output: null,
        toolCalls: null,
      })),
      [],
    );
  const evaluator: HarnessEvaluator = {
    kind: "sandbox",
    sandboxRuns: () => 0,
    scoreKey: async () => "key",
    evaluate: async ({ cases, variant }) => ({
      status: "completed",
      score: scoreOf(cases, variant),
    }),
  };
  const deps: HarnessDeps = {
    db,
    now: () => new Date(),
    methods: methodsWith({ gepa: trainer("prompt"), ace: trainer("playbook") }),
    async prepare(run) {
      const cases = await prepareCases(run, { db, datasets, traces: harnessTraces() });
      if (!cases.ok) return cases;
      const { datasetId, split, notes } = cases;
      return { ok: true, change: { evaluator: "sandbox", datasetId, split, notes } };
    },
    loadCases: (run) => loadHarnessCases(run, { datasets }),
    scoreRecorded: async (_run, cases) => ({
      status: "scored",
      score: scoreOf(cases, { prompt: null, playbook: null }),
    }),
    evaluate: async (_run, cases, variant) => ({
      status: "scored",
      score: scoreOf(cases, variant),
    }),
    complete: async () => assert.fail("the method calls no model"),
    scoreVersions: async () => assert.fail("no measurement"),
    scoreArms: (run, candidate, cases) =>
      scoreArms(run, candidate, cases, {
        db,
        evaluator,
        limits: { check: async () => assert.fail("no sandbox runs") },
        runsToday: async () => 0,
      }),
  };
  const live = { db, enabled: async () => true, now: () => new Date() };
  const round = async (part: CandidateKind = "prompt"): Promise<HarnessRunRow> => {
    const started = await startHarnessRun(
      {
        subject: { organizationId: ORGANIZATION_ID, projectId: PROJECT_ID },
        part,
        promptId: prompt.id,
        startedBy: "user_1",
      },
      { ...live, funds: freeFunds, queue: async () => {} },
    );
    assert.ok(started.ok, JSON.stringify(started));
    const { id } = started.run;
    for (let job = 0; job < MAX_ERRORS; job += 1) await advanceHarnessRun(PROJECT_ID, id, deps);
    const ended = await getHarnessRun(PROJECT_ID, id, db);
    assert.ok(ended);
    return ended;
  };
  const candidateOf = async ({ id }: HarnessRunRow) => {
    const [candidate] = await candidatesOf(id, db);
    assert.ok(candidate);
    return { projectId: PROJECT_ID, candidateId: candidate.id };
  };
  const ship = async (run: HarnessRunRow) => {
    const input = await candidateOf(run);
    const shipped = await shipHarnessCandidate({ ...input, actor: "user_1" }, live);
    assert.ok(shipped.ok, JSON.stringify(shipped));
  };
  const withdraw = async (run: HarnessRunRow) =>
    assert.ok((await withdrawPlaybook(await candidateOf(run), live)).ok);
  let minute = 0;
  /** Later turns, each in its own session. */
  const turns = (count: number, over: (index: number) => Partial<SeedTurn> = () => ({})) =>
    seedTurns(
      db,
      Array.from({ length: count }, (_, index) => {
        minute += 1;
        return { session: `s${minute}`, minute, ...over(index) };
      }),
    );
  return { db, prompt, next, saw, round, ship, withdraw, turns };
}

const ids = (some: ReadonlyArray<{ id: string }> = []) => some.map(({ id }) => id);
const splitOf = ({ split, outcomeMessage }: HarnessRunRow): StoredSplit => {
  assert.ok(split, outcomeMessage ?? "");
  return split;
};
const learnedIn = (run: HarnessRunRow) => {
  const { train, validation } = splitOf(run);
  return [...ids(train), ...ids(validation)];
};
const readIn = (run: HarnessRunRow) => [...learnedIn(run), ...ids(splitOf(run).test)];

test("the first round learns from 40 tasks, the failed ones first, and tests on the newest", async () => {
  const t = await setup();
  // The oldest 25 failed, and 5 of the newest.
  const turnIds = await t.turns(150, (index) => ({ failed: index < 25 || index >= 145 }));
  const run = await t.round();
  assert.equal(run.status, "completed", run.outcomeMessage ?? "");
  assert.deepEqual(ids(splitOf(run).test), turnIds.slice(-60), "no look at what failed");
  const learned = learnedIn(run);
  assert.equal(learned.length, 40);
  assert.ok(turnIds.slice(0, 25).every((id) => learned.includes(id)));
  assert.ok(
    turnIds.slice(75, 90).every((id) => learned.includes(id)),
    "and then the newest",
  );
});

test("a second round reads only newer tasks and the saved hard cases", async () => {
  const t = await setup();
  await t.turns(100);
  const first = await t.round();
  assert.deepEqual(splitOf(first).saved, [], "nothing is saved yet");
  await t.ship(first);

  const later = await t.turns(100);
  t.next.text = `${t.next.text} Say the date.`;
  const second = await t.round();
  assert.equal(second.status, "completed", second.outcomeMessage ?? "");
  assert.deepEqual(readIn(second).toSorted(), later.toSorted(), "all new tasks, and no other");
  assert.ok(learnedIn(second).length <= 40);

  const saved = ids(splitOf(second).saved);
  assert.equal(saved.length, MAX_SAVED_CASES);
  const { test: tested } = splitOf(first);
  assert.ok(saved.every((id) => ids(tested).includes(id)));
  assert.ok(!saved.some((id) => learnedIn(first).includes(id)), "no training read them");
  assert.ok(!saved.some((id) => t.saw.train.includes(id) || t.saw.hard.includes(id)));
  const loaded = await loadHarnessCases(second, { datasets: createDrizzleDatasetStore(t.db) });
  assert.deepEqual(ids(loaded.saved), saved);
  assert.ok(
    loaded.saved.every(({ content }) => content),
    "with their text, to run them again",
  );
});

test("the set of hard cases is full at 20, and the oldest make room", async () => {
  const t = await setup();
  await t.turns(33);
  const first = await t.round();
  assert.equal(splitOf(first).test.length, 20);
  await t.ship(first);
  await t.turns(33);
  t.next.text = `${t.next.text} Say the date.`;
  const second = await t.round();
  await t.ship(second);
  const rows = await t.db.select().from(harnessHardCases);
  assert.deepEqual(
    rows.map(({ caseId }: { caseId: string }) => caseId).toSorted(),
    ids(splitOf(second).test).toSorted(),
  );
  assert.ok(rows.every(({ version }: { version: number }) => version === t.prompt.version + 2));
});

test("too few new tasks: the round says so, starts nothing, and loses none of them", async () => {
  const t = await setup();
  await t.turns(100);
  await t.round();
  const [point] = await t.db.select().from(harnessReadPoints);
  const few = await t.turns(10);
  const refused = await t.round();
  assert.deepEqual([refused.status, refused.outcomeCode], ["refused", "too_few_cases"]);
  assert.match(refused.outcomeMessage ?? "", /10 unread cases .*at least .* 20 to test/);
  assert.equal(refused.split, null);
  assert.deepEqual(await t.db.select().from(harnessReadPoints), [point], "the point stays");

  const more = await t.turns(30);
  const second = await t.round();
  assert.deepEqual(readIn(second).toSorted(), [...few, ...more].toSorted());
});

test("a round that failed, or that had no model, does not move the point", async () => {
  const t = await setup();
  const first = await t.turns(60);
  t.next.breaks = true;
  const failed = await t.round();
  assert.equal(failed.status, "failed");
  t.next.breaks = false;
  t.next.hasModel = false;
  const empty = await t.round();
  assert.deepEqual([empty.status, empty.outcomeCode], ["completed", "no_candidate"]);
  assert.deepEqual(await t.db.select().from(harnessReadPoints), []);

  t.next.hasModel = true;
  const newer = await t.turns(20);
  const second = await t.round();
  assert.equal(second.status, "completed", second.outcomeMessage ?? "");
  assert.ok(
    first.some((id) => readIn(second).includes(id)),
    "their tasks are read again",
  );
  assert.ok(newer.every((id) => readIn(second).includes(id)));
  const learned = [failed, empty, second].flatMap(learnedIn);
  const tested = ids(splitOf(second).test);
  assert.ok(!tested.some((id) => learned.includes(id)), "no training read a test case");
});

test("a later turn of a session that a round learned from never tests", async () => {
  const t = await setup();
  await t.turns(60);
  const first = await t.round();
  const [learned] = splitOf(first).train;
  assert.ok(learned);
  const [same] = await t.turns(1, () => ({ session: learned.sessionId }));
  await t.turns(45);
  // The newest turn of all is in that session too.
  const [last] = await t.turns(1, () => ({ session: learned.sessionId }));
  const second = await t.round();
  assert.equal(second.status, "completed", second.outcomeMessage ?? "");
  const { test: tested } = splitOf(second);
  assert.ok(![same, last].some((id) => ids(tested).includes(id ?? "")));
});

test("each part has its own point and its own hard cases", async () => {
  const t = await setup();
  const all = await t.turns(60);
  const prompt = await t.round("prompt");
  await t.ship(prompt);
  const playbook = await t.round("playbook");
  assert.equal(playbook.status, "completed", playbook.outcomeMessage ?? "");
  assert.ok(readIn(playbook).every((id) => all.includes(id)));
  assert.deepEqual(splitOf(playbook).saved, []);
  assert.equal((await t.db.select().from(harnessReadPoints)).length, 2);
});

test("the hard cases count only while the version that repaired them is live", async () => {
  const t = await setup();
  await t.turns(60);
  const prompt = await t.round("prompt");
  await t.ship(prompt);
  await updatePrompt(PROJECT_ID, t.prompt.id, undefined, { text: "Another text." }, t.db);
  await t.turns(60);
  const second = await t.round("prompt");
  assert.deepEqual(splitOf(second).saved, []);
  assert.match(second.notes.join(" "), /20 saved hard cases of the prompt are not checked/);

  const playbook = await t.round("playbook");
  await t.ship(playbook);
  await t.withdraw(playbook);
  await t.turns(60);
  assert.deepEqual(splitOf(await t.round("playbook")).saved, []);
});
