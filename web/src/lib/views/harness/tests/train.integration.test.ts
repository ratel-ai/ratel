import assert from "node:assert/strict";
import { test } from "node:test";
import { createEvalsDb, ORGANIZATION_ID, PROJECT_ID } from "@/lib/views/evals/tests/support";
import { scoreArms } from "../arms";
import { scoreBatch } from "../batches";

import type { HarnessEvaluator } from "../evaluator";
import { HARNESS_METHODS } from "../methods";
import { MAX_CANDIDATES } from "../plan";
import { agentAnswersOf, candidatesOf, getHarnessRun, insertHarnessRun } from "../queries";
import { advanceHarnessRun, type HarnessCases, type HarnessDeps } from "../run";
import { splitCases, withinLimits } from "../split";
import type { TrainerContext } from "../trainer";
import type { CaseScore, HarnessCase, HarnessMethodId, HarnessVariant } from "../types";
import { variantScoreOf } from "../variant-score";
import { BASE_TEXT } from "./test-support";

/**
 * Whole runs with the real plan, the real methods, the kept scores and the arms. Only the agent, the
 * judge of the recorded answers and the model are fakes, and the agent counts each answer.
 */

type World = {
  method: HarnessMethodId;
  cases?: number;
  /** The recorded answers: true is a pass. */
  recorded?: (one: HarnessCase, set: keyof HarnessCases) => boolean;
  /** The answer of the agent with the candidate of this number, from 1. The baseline is 0. */
  passes?: (candidate: number, one: HarnessCase, set: keyof HarnessCases) => boolean;
  /** Throws after this many scorings: the process stops before it can save. */
  stopAfter?: number;
};

function harnessCase(index: number): HarnessCase {
  return {
    id: `c${index}`,
    sessionId: `s${index}`,
    endedAt: new Date(index * 60_000),
    failed: false,
    evalCaseId: null,
    content: {
      input: `ask ${index}`,
      earlierTurns: [],
      toolFixtures: [],
      expectedOutput: null,
    },
    recordedOutput: "An answer.",
  };
}

async function setup(world: World) {
  const { db } = await createEvalsDb();
  const split = splitCases(
    Array.from({ length: world.cases ?? 200 }, (_, at) => harnessCase(at)),
    "seed",
  );
  assert.ok(split.ok, JSON.stringify(split));
  const cases: HarnessCases = { ...split.sets, saved: [] };
  const setOf = (id: string) =>
    (["train", "validation", "test"] as const).find((set) =>
      cases[set].some((one) => one.id === id),
    ) ?? "test";
  const saw = {
    /** Each answer that the agent gave, with the number of its candidate. */
    answers: [] as Array<{ candidate: number; id: string }>,
    judged: [] as string[],
    given: new Set<string>(),
    requests: [] as string[],
  };
  const texts: string[] = [];
  /** The candidates have the numbers 1, 2, 3… in the order that the model makes them. */
  const numberOf = ({ prompt, playbook }: HarnessVariant) =>
    prompt ? texts.indexOf(prompt.text) + 1 : (playbook?.items.length ?? 0);
  const scoreOf = (one: HarnessCase, isPass: boolean): CaseScore => ({
    caseId: one.id,
    result: isPass ? "pass" : "fail",
    reasons: isPass ? [] : [`why ${one.id}`],
    output: `answer of ${one.id}`,
    toolCalls: null,
  });
  const evaluator: HarnessEvaluator = {
    kind: "stand-in",
    sandboxRuns: () => 0,
    scoreKey: async () => "key",
    async evaluate({ cases: some, variant }) {
      const candidate = numberOf(variant);
      const scores = some.map((one) => {
        saw.answers.push({ candidate, id: one.id });
        return scoreOf(one, world.passes?.(candidate, one, setOf(one.id)) ?? false);
      });
      const standIn = {
        models: ["m"],
        replacedModels: [],
        fidelity: { matched: some.length, total: some.length },
        madeUpShare: null,
        promptRecorded: true,
        notes: [],
      };
      return { status: "completed", score: { ...variantScoreOf(scores, []), standIn } };
    },
  };
  const parts = {
    db,
    evaluator,
    limits: { check: async () => assert.fail("no sandbox runs") },
    runsToday: async () => 0,
  };
  const { trainer: real, ...method } = HARNESS_METHODS[world.method];
  const watch = (context: TrainerContext) => {
    for (const one of [...context.train, ...context.hard]) saw.given.add(one.case.id);
  };
  let left = world.stopAfter ?? Number.POSITIVE_INFINITY;
  const deps: HarnessDeps = {
    db,
    now: () => new Date(),
    methods: {
      ...HARNESS_METHODS,
      [world.method]: {
        ...method,
        trainer: () => {
          const trainer = real();
          return {
            ...trainer,
            propose: (state: unknown, context: TrainerContext) => {
              watch(context);
              return trainer.propose(state, context);
            },
          };
        },
      },
    },
    prepare: async () => ({
      ok: true,
      change: { evaluator: "stand-in" },
    }),
    loadCases: async () => cases,
    scoreRecorded: async (_run, some) => {
      saw.judged.push(...some.map(({ id }) => id));
      const isPass = world.recorded ?? (() => false);
      const scores = some.map((one) => scoreOf(one, isPass(one, setOf(one.id))));
      return { status: "scored", score: variantScoreOf(scores, []) };
    },
    evaluate: async (run, some, variant) => {
      const answer = await scoreBatch(run, some, variant, parts);
      left -= 1;
      if (left === 0) throw new Error("the process stopped");
      return answer;
    },
    complete: async (_run, feature, request) => {
      saw.requests.push(request.user);
      const count = saw.requests.length;
      if (feature === "harness_gepa_reflect") {
        texts.push(`Rewrite ${count}.`);
        return { ok: true, text: JSON.stringify({ prompt: `Rewrite ${count}.` }), costUsd: 0.1 };
      }
      const key = feature === "harness_ace_reflect" ? "lessons" : "add";
      return { ok: true, text: JSON.stringify({ [key]: [`Lesson ${count}.`] }), costUsd: 0.01 };
    },
    scoreVersions: async () => ({ ok: true, done: true }),
    scoreArms: (run, candidate, some) => scoreArms(run, candidate, some, parts),
  };
  const { id } = await insertHarnessRun(
    {
      projectId: PROJECT_ID,
      organizationId: ORGANIZATION_ID,
      methods: [world.method],
      seed: "seed",
      baseText: BASE_TEXT,
      startedBy: "user_1",
    },
    db,
  );
  const advance = async () => {
    await advanceHarnessRun(PROJECT_ID, id, deps);
    const run = await getHarnessRun(PROJECT_ID, id, db);
    assert.ok(run);
    return run;
  };
  const answersOn = (set: keyof HarnessCases) => saw.answers.filter((one) => setOf(one.id) === set);
  const candidate = async () => (await candidatesOf(id, db))[0] ?? null;
  return { db, id, cases, saw, advance, answersOn, candidate };
}

/** The most that a run can use: no candidate passes all hard cases, and one wins at the end. */
const LONG: Omit<World, "method"> = {
  passes: (candidate, one, set) =>
    set === "train" ? Number(one.id.slice(1)) % 10 < candidate - 1 : candidate > 0,
};

for (const method of ["gepa", "ace"] as const) {
  test(`${method}: a whole run uses at most 120 agent answers to train and 120 to test`, async () => {
    const t = await setup({ method, ...LONG });
    const run = await t.advance();
    assert.deepEqual([run.status, run.outcomeCode], ["completed", null], run.outcomeMessage ?? "");
    const training = t.answersOn("train").length + t.answersOn("validation").length;
    // ACE reads the 20 training cases in 5 batches, and each one makes a candidate.
    const candidates = method === "ace" ? 5 : MAX_CANDIDATES;
    const most = candidates * 10 + 40;
    assert.deepEqual([training, t.answersOn("test").length], [most, 120]);
    assert.deepEqual(await agentAnswersOf(t.id, t.db), { training: most, test: 120 });
    const tried = new Set(t.answersOn("train").map((one) => one.candidate));
    assert.equal(tried.size, candidates);
    // The baseline runs only in the test.
    assert.ok(!tried.has(0) && t.answersOn("validation").every((one) => one.candidate > 0));
    assert.equal(t.answersOn("test").filter((one) => one.candidate === 0).length, 60);

    const byCandidate = Map.groupBy(t.answersOn("train"), (one) => one.candidate);
    const [first, ...others] = [...byCandidate.values()].map((some) => some.map(({ id }) => id));
    assert.equal(first?.length, 10);
    for (const ids of others) assert.deepEqual(ids, first, "all candidates get the same cases");

    const held = [...t.saw.given, ...t.saw.judged].filter((id) =>
      t.cases.test.some((one) => one.id === id),
    );
    assert.deepEqual(held, [], "no test case reaches the method or the judge of the training");
    assert.ok([...t.saw.given].every((id) => t.cases.train.some((one) => one.id === id)));
    for (const { content } of [...t.cases.test, ...t.cases.validation]) {
      const ask = JSON.stringify(content?.input);
      assert.ok(!t.saw.requests.some((user) => user.includes(ask)), "nor the model");
    }
  });

  test(`${method}: a job that stops and runs again pays for no answer twice`, async () => {
    const whole = await setup({ method, ...LONG });
    await whole.advance();
    // It stops after a scoring on the hard cases, and after one on the validation cases.
    for (const stopAfter of method === "ace" ? [3, 6] : [3, 9]) {
      const t = await setup({ method, ...LONG, stopAfter });
      assert.equal((await t.advance()).status, "training", "the job stopped");
      const run = await t.advance();
      assert.equal(run.status, "completed", run.outcomeMessage ?? "");
      assert.deepEqual(t.saw.answers, whole.saw.answers);
      assert.equal(t.saw.requests.length, whole.saw.requests.length);
    }
  });
}

test("the hard cases are the ones that failed, and cases that passed fill them up", async () => {
  const some = new Set<string>();
  const t = await setup({
    method: "gepa",
    // Four training cases fail, and all validation cases do.
    recorded: (one, set) => {
      if (set !== "train") return false;
      if (some.size < 4) some.add(one.id);
      return !some.has(one.id);
    },
    passes: () => true,
  });
  await t.advance();
  const hard = t.answersOn("train").map(({ id }) => id);
  assert.equal(hard.length, 10);
  assert.ok([...some].every((id) => hard.includes(id)));
});

test("the validation cases do not depend on any result", async () => {
  const validation = async (world: Partial<World>) => {
    const t = await setup({ method: "gepa", ...LONG, ...world });
    await t.advance();
    return [...new Set(t.answersOn("validation").map(({ id }) => id))];
  };
  const first = await validation({});
  assert.equal(first.length, 20);
  const other = await validation({ recorded: (one) => Number(one.id.slice(1)) % 3 === 0 });
  assert.deepEqual(other, first);
});

test("a candidate that passes all hard cases ends the search", async () => {
  const t = await setup({ method: "gepa", passes: (candidate) => candidate > 0 });
  const run = await t.advance();
  assert.equal(run.outcomeCode, null);
  assert.equal(t.saw.requests.length, 1);
  assert.deepEqual([t.answersOn("train").length, t.answersOn("validation").length], [10, 20]);
});

test("the winner is the best on the validation cases, not on the hard ones", async () => {
  const t = await setup({
    method: "gepa",
    passes: (candidate, one, set) => {
      const at = Number(one.id.slice(1));
      // The third one is the best on the hard cases, and the second one is better on the others.
      if (set === "train") return at % 10 < (candidate === 3 ? 6 : candidate === 2 ? 4 : 0);
      return candidate === 2 || (candidate === 3 && at % 2 === 0);
    },
  });
  const run = await t.advance();
  assert.equal(run.outcomeCode, null, run.outcomeMessage ?? "");
  assert.match((await t.candidate())?.promptText ?? "", /^Rewrite 2\.$/);
  assert.match((await t.candidate())?.summary ?? "", /passed 20 of 20 validation cases/);
});

test("a candidate that does not beat the recorded answers is no candidate, and no arm runs", async () => {
  const t = await setup({
    method: "gepa",
    // On the validation cases it passes as many as the recorded answers did.
    recorded: (one, set) => set === "validation" && Number(one.id.slice(1)) % 2 === 0,
    passes: (_candidate, one, set) => set === "train" || Number(one.id.slice(1)) % 2 === 0,
  });
  const run = await t.advance();
  assert.equal(run.outcomeCode, "no_candidate");
  assert.match(run.outcomeMessage ?? "", /passed (\d+) of 20 .* recorded answers passed \1\./);
  assert.equal(t.answersOn("test").length, 0);
});

test("with nothing to gain, the run ends before it asks the agent or the model", async () => {
  for (const recorded of [() => true, (_one: HarnessCase, set: string) => set === "validation"]) {
    const t = await setup({ method: "ace", recorded });
    const run = await t.advance();
    assert.equal(run.outcomeCode, "no_candidate");
    assert.deepEqual([t.saw.answers.length, t.saw.requests.length], [0, 0]);
  }
});

test("a project with few cases runs with smaller sets, down to the minimum", async () => {
  for (const [cases, sizes] of [
    [28, [5, 3, 20]],
    [50, [10, 10, 30]],
    [200, [20, 20, 60]],
  ] as const) {
    const t = await setup({ method: "gepa", cases, passes: (candidate) => candidate > 0 });
    const { train, validation, test: held } = t.cases;
    assert.deepEqual([train.length, validation.length, held.length], sizes);
    const run = await t.advance();
    assert.deepEqual([run.status, run.outcomeCode], ["completed", null], run.outcomeMessage ?? "");
    assert.equal(t.answersOn("test").length, 2 * held.length);
  }
});

test("a long session does not push a set over its limit", () => {
  const split = splitCases(
    Array.from({ length: 200 }, (_, at) => ({
      ...harnessCase(at),
      sessionId: `s${Math.floor(at / 25)}`,
    })),
    "seed",
  );
  assert.ok(split.ok);
  const { train, validation, test: held } = split.sets;
  assert.deepEqual([train.length, validation.length, held.length], [15, 20, 60]);
  assert.equal(held.at(-1)?.id, "c199");
  const sessions = [train, validation, held].map((set) => new Set(set.map((c) => c.sessionId)));
  assert.equal(
    new Set(sessions.flatMap((one) => [...one])).size,
    sessions.reduce((n, s) => n + s.size, 0),
  );
  assert.deepEqual(withinLimits(split.sets), split.sets);
});
