import assert from "node:assert/strict";
import { test } from "node:test";
import { createEvalsDb, ORGANIZATION_ID, PROJECT_ID } from "@/lib/views/evals/tests/support";
import { scoreArms } from "../arms";
import { scoreBatch } from "../batches";

import type { HarnessEvaluator } from "../evaluator";
import { HARNESS_METHODS } from "../methods";
import {
  agentAnswersOf,
  armResultsOf,
  candidatesOf,
  getHarnessRun,
  insertHarnessRun,
} from "../queries";
import { advanceHarnessRun, type HarnessCases, type HarnessDeps } from "../run";
import { harnessReadPoints } from "../schema";
import { splitCases, withinLimits } from "../split";
import type { HarnessTrainer, TrainerContext } from "../trainer";
import type { CaseScore, HarnessCase, HarnessMethodId, HarnessVariant } from "../types";
import { variantScoreOf } from "../variant-score";
import { BASE_TEXT, dummyTrainer, unseen } from "./test-support";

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
  /** In place of the real method. */
  trainer?: HarnessTrainer;
  /** The saved hard cases of the part, which the live version passes. */
  saved?: number;
  /** A candidate that fails a case can pass it in the second try. */
  passesAgain?: (one: HarnessCase) => boolean;
  /** The share of the tool answers that a model made up. */
  madeUp?: number;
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
  const saved = Array.from({ length: world.saved ?? 0 }, (_, at) => ({
    ...harnessCase(at),
    id: `saved-${at}`,
    sessionId: `saved-${at}`,
  }));
  const cases: HarnessCases = { ...withinLimits(split.sets, saved.length), saved };
  const setOf = (id: string) =>
    (["train", "validation", "test", "saved"] as const).find((set) =>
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
    async evaluate({ cases: some, variant, ref }) {
      const candidate = numberOf(variant);
      // As the real one: a longer list with the same ref runs only the new cases.
      const done = new Map(
        (ref && "standIn" in ref ? ref.standIn : []).map(({ score }) => [score.caseId, score]),
      );
      const scores = some.map((one) => {
        const known = done.get(one.id);
        if (known) return known;
        const isAgain = saw.answers.some((old) => old.candidate === candidate && old.id === one.id);
        saw.answers.push({ candidate, id: one.id });
        const passes = world.passes?.(candidate, one, setOf(one.id)) ?? false;
        return scoreOf(one, passes || (isAgain && (world.passesAgain?.(one) ?? false)));
      });
      const standIn = {
        models: ["m"],
        replacedModels: [],
        fidelity: { matched: some.length, total: some.length },
        madeUpShare: world.madeUp ?? null,
        promptRecorded: true,
        notes: [],
      };
      return {
        status: "completed",
        score: { ...variantScoreOf(scores, []), standIn },
        ref: {
          standIn: scores.map((score) => ({
            score,
            costUsd: null,
            latencyMs: null,
            replay: null,
          })),
        },
      };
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
          const trainer = world.trainer ?? real();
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
    evaluate: async (run, some, variant, options) => {
      const answer = await scoreBatch(run, some, variant, parts, options);
      left -= 1;
      if (left === 0) throw new Error("the process stopped");
      return answer;
    },
    complete: async (_run, feature, request) => {
      saw.requests.push(request.user);
      const count = saw.requests.length;
      if (feature === "harness_gepa_reflect") {
        // It edits the best prompt until now, which is in the request.
        const base = /<prompt>\n([\s\S]*?)\n<\/prompt>/.exec(request.user)?.[1];
        texts.push(`${base}\nRule ${count}.`);
        const edits = [{ find: "", replace: `Rule ${count}.` }];
        return { ok: true, text: JSON.stringify({ edits }), costUsd: 0.1 };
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

const at = (one: HarnessCase) => Number(one.id.replace(/\D/g, ""));

/**
 * The most that a run can use: no candidate passes all hard cases, some saved cases need a second try,
 * and the test needs all its cases.
 */
const LONG: Omit<World, "method"> = {
  passes: (candidate, one, set) => {
    if (set === "train") return at(one) % 10 < candidate;
    if (set === "saved") return at(one) >= 7;
    // In the test one case in ten improves, so no early look is clear.
    if (set === "test") return candidate > 0 && at(one) % 10 === 0;
    return candidate > 0;
  },
  passesAgain: () => true,
  saved: 20,
};

for (const method of ["gepa", "ace"] as const) {
  test(`${method}: a whole run never uses more than 180 agent answers`, async () => {
    const t = await setup({ method, ...LONG });
    const run = await t.advance();
    assert.deepEqual([run.status, run.outcomeCode], ["completed", null], run.outcomeMessage ?? "");
    assert.deepEqual(
      (["train", "saved", "validation", "test"] as const).map((set) => t.answersOn(set).length),
      [30, 27, 3, 120],
    );
    assert.equal(t.saw.answers.length, 180);
    assert.deepEqual(await agentAnswersOf(t.id, t.db), { training: 60, test: 120 });
    const tried = new Set(t.answersOn("train").map((one) => one.candidate));
    assert.equal(tried.size, 3);
    // The baseline runs only in the test.
    assert.ok(!tried.has(0) && t.answersOn("validation").every((one) => one.candidate > 0));
    assert.equal(t.answersOn("test").filter((one) => one.candidate === 0).length, 60);

    const byCandidate = Map.groupBy(t.answersOn("train"), (one) => one.candidate);
    const [first, ...others] = [...byCandidate.values()].map((some) => some.map(({ id }) => id));
    assert.equal(first?.length, 10);
    for (const ids of others) assert.deepEqual(ids, first, "all candidates get the same cases");

    const held = [...t.saw.given, ...t.saw.judged].filter((id) =>
      [...t.cases.test, ...t.cases.saved].some((one) => one.id === id),
    );
    assert.deepEqual(held, [], "no test case and no saved case reaches the method or the judge");
    assert.ok([...t.saw.given].every((id) => t.cases.train.some((one) => one.id === id)));
    for (const { content } of [...t.cases.test, ...t.cases.validation]) {
      const ask = JSON.stringify(content?.input);
      assert.ok(!t.saw.requests.some((user) => user.includes(ask)), "nor the model");
    }
  });

  test(`${method}: a run that is clear after 20 test cases uses at most 100 agent answers`, async () => {
    const t = await setup({
      method,
      ...LONG,
      passes: (candidate, one, set) =>
        set === "test" ? candidate > 0 : (LONG.passes?.(candidate, one, set) ?? false),
    });
    const run = await t.advance();
    assert.deepEqual([run.status, run.outcomeCode], ["completed", null], run.outcomeMessage ?? "");
    assert.equal(t.answersOn("test").length, 40);
    assert.equal(t.saw.answers.length, 100);
    const arms = await armResultsOf(t.id, t.db);
    assert.deepEqual(
      arms.map((row) => [row.cases, row.passed]).toSorted(),
      [
        [20, 0],
        [20, 20],
      ].toSorted(),
    );
    const idsOf = arms.map(({ caseResults }) => caseResults?.map(({ caseId }) => caseId));
    assert.deepEqual(idsOf[0], idsOf[1], "both arms have the same cases");
  });

  test(`${method}: a job that stops and runs again pays for no answer twice`, async () => {
    const whole = await setup({ method, ...LONG });
    await whole.advance();
    // It stops after a scoring on the hard cases, on the saved cases, and on the second try.
    for (const stopAfter of [2, 4, 5]) {
      const t = await setup({ method, ...LONG, stopAfter });
      assert.equal((await t.advance()).status, "training", "the job stopped");
      const run = await t.advance();
      assert.equal(run.status, "completed", run.outcomeMessage ?? "");
      assert.deepEqual(t.saw.answers, whole.saw.answers);
      assert.equal(t.saw.requests.length, whole.saw.requests.length);
    }
  });
}

test("a candidate that breaks old hard cases is no candidate, and the run says why", async () => {
  const t = await setup({
    method: "gepa",
    saved: 10,
    // It repairs all new failures, and it breaks two of the old ones. One more fails by chance.
    passes: (candidate, one, set) => candidate > 0 && (set !== "saved" || at(one) >= 3),
    passesAgain: (one) => at(one) === 0,
  });
  const run = await t.advance();
  assert.deepEqual([run.status, run.outcomeCode], ["completed", "no_candidate"]);
  assert.match(run.outcomeMessage ?? "", /broke 2 of 10 saved hard cases/);
  assert.equal(await t.candidate(), null);
  assert.deepEqual([t.answersOn("saved").length, t.answersOn("test").length], [13, 0]);
});

test("one saved case that fails by chance does not refuse a candidate", async () => {
  const t = await setup({
    method: "gepa",
    saved: 1,
    passes: (candidate, _one, set) => candidate > 0 && set !== "saved",
    passesAgain: () => true,
  });
  const run = await t.advance();
  assert.equal(run.outcomeCode, null, run.outcomeMessage ?? "");
  assert.equal(t.answersOn("saved").length, 2);
});

test("a test with no lead after 40 cases stops there", async () => {
  const t = await setup({
    method: "gepa",
    passes: (candidate, _one, set) => candidate > 0 && set !== "test",
  });
  const run = await t.advance();
  assert.equal(run.outcomeCode, null, run.outcomeMessage ?? "");
  assert.equal(t.answersOn("test").length, 80);
});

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
    const t = await setup({ method: "gepa", passes: (n) => n > 0, ...world });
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

test("the best on the hard cases goes on alone, and it must beat the recorded answers there", async () => {
  const t = await setup({
    method: "gepa",
    passes: (candidate, one, set) => {
      if (set === "train") return at(one) % 10 < (candidate === 2 ? 6 : 3);
      return candidate === 2;
    },
  });
  const run = await t.advance();
  assert.equal(run.outcomeCode, null, run.outcomeMessage ?? "");
  assert.match((await t.candidate())?.promptText ?? "", /Rule 2\.$/);
  assert.match((await t.candidate())?.summary ?? "", /passed 20 of 20 validation cases/);
  assert.equal(t.answersOn("validation").length, 20);

  const none = await setup({ method: "gepa", passes: (_candidate, _one, set) => set !== "train" });
  assert.equal((await none.advance()).outcomeCode, "no_candidate");
  assert.equal(none.answersOn("validation").length, 0);
});

test("a rewrite of the whole text is no candidate, whatever the method", async () => {
  const t = await setup({
    method: "gepa",
    trainer: dummyTrainer("gepa", { kind: "prompt", text: "Another text." }, unseen()),
  });
  const run = await t.advance();
  assert.equal(run.outcomeCode, "no_candidate");
  assert.match(
    run.outcomeMessage ?? "",
    /not a small edit of the live version. It keeps 0 of the 5/,
  );
  assert.equal(t.saw.answers.length, 0);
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
    assert.equal(t.answersOn("test").length, 40, "clear at the first look");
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

/** ACE lessons that pass nothing on the hard cases, or that fail in a later step. */
const FAILS: Record<string, Omit<World, "method">> = {
  "the hard cases": { passes: () => false },
  "the saved cases": {
    saved: 10,
    passes: (candidate, _one, set) => candidate > 0 && set !== "saved",
  },
  "the validation": { passes: (candidate, _one, set) => candidate > 0 && set !== "validation" },
  "the test": { passes: (candidate, _one, set) => candidate > 0 && set !== "test" },
};

for (const [step, world] of Object.entries(FAILS)) {
  test(`a lesson that fails ${step} on many made-up tool answers stays, as not tested`, async () => {
    const t = await setup({ method: "ace", ...world, madeUp: 0.63 });
    const run = await t.advance();
    assert.deepEqual([run.status, run.outcomeCode], ["completed", "untested"]);
    assert.match(run.outcomeMessage ?? "", /^A model made up 63% of the tool answers/);
    const kept = await t.candidate();
    assert.match(kept?.playbook?.items[0]?.text ?? "", /^Lesson \d\.$/);
    const points = await t.db.select().from(harnessReadPoints);
    assert.deepEqual(points, [], "the next run can learn from the same tasks");
  });
}

test("with real tool answers a lesson that fails is no candidate, and the run says that a fact can be missing", async () => {
  for (const madeUp of [0, 0.29]) {
    const t = await setup({ method: "ace", ...FAILS["the hard cases"], madeUp });
    const run = await t.advance();
    assert.deepEqual([run.outcomeCode, await t.candidate()], ["no_candidate", null]);
    assert.match(run.outcomeMessage ?? "", /can also miss a fact\. No text can give it/);
  }
});

test("a gain that the test proves counts, also with many made-up answers", async () => {
  const t = await setup({ method: "ace", passes: (candidate) => candidate > 0, madeUp: 0.63 });
  const run = await t.advance();
  assert.deepEqual([run.status, run.outcomeCode], ["completed", null]);
});
