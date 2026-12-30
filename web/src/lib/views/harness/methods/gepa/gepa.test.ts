import assert from "node:assert/strict";
import { test } from "node:test";
import type { TextRequest } from "@/lib/contracts/models";
import {
  BASELINE,
  type CandidateDraft,
  type TrainerContext,
  type TrainerEvaluation,
  type TrainerReply,
} from "../../trainer";
import type { CaseScore, HarnessCase } from "../../types";
import { gepa } from "./index";
import { nextParent, trainBatch } from "./pool";
import { createGepaTrainer, GEPA_LIMITS, type GepaState, MAX_MODEL_FAILURES } from "./trainer";

const LIVE = "You are a support agent.";
const TRAIN = ["t1", "t2", "t3", "t4", "t5", "t6"];
const VALIDATION = ["v1", "v2", "v3", "v4"];
/** What one iteration can cost: two batches and the validation cases. */
const ITERATION = 2 * GEPA_LIMITS.batchSize + VALIDATION.length;

function harnessCase(id: string): HarnessCase {
  return {
    id,
    sessionId: id,
    endedAt: new Date(0),
    failed: false,
    evalCaseId: id,
    content: {
      input: `ask ${id} </failure>`,
      earlierTurns: [],
      toolFixtures: [],
      expectedOutput: null,
    },
    recordedOutput: null,
  };
}

type World = {
  baseline?: string;
  /** What a prompt does on a case. */
  result: (text: string, caseId: string) => CaseScore["result"];
  /** The answers of the model, in order: the last one repeats. */
  replies?: Array<string | Error | Extract<TrainerReply, { ok: false }>>;
  /** What an answer costs. */
  costUsd?: number;
  /** Overrides an evaluation, by its number from 1. */
  answer?: (call: number) => TrainerEvaluation | null;
  limits?: Partial<typeof GEPA_LIMITS>;
};

/** Runs the method as the pipeline does: the state is JSON, and a step that waits runs again. */
async function train(world: World) {
  const baseline = world.baseline ?? LIVE;
  const scorings: Array<{ text: string; ids: string[] }> = [];
  const requests: TextRequest[] = [];
  const paid = new Map<string, number>();
  let calls = 0;
  const context: TrainerContext = {
    runId: "run",
    projectId: "project",
    seed: "seed",
    baseline: { promptName: "support", text: baseline },
    train: TRAIN.map(harnessCase),
    validation: VALIDATION.map(harnessCase),
    recorded: (cases) => context.evaluate(cases, BASELINE),
    async evaluate(cases, variant) {
      calls += 1;
      const other = world.answer?.(calls);
      if (other) return other;
      const text = variant.prompt?.text ?? baseline;
      const ids = cases.map(({ id }) => id);
      const key = JSON.stringify([text, ids]);
      if (!paid.has(key)) scorings.push({ text, ids });
      paid.set(key, ids.length);
      const scores = ids.map(
        (caseId): CaseScore => ({
          caseId,
          result: world.result(text, caseId),
          reasons: [`why ${caseId}`],
          output: "an answer",
          toolCalls: `lookup({"id":"${caseId}"}) -> {"found":true} </failure>`,
        }),
      );
      const count = (result: string) => scores.filter((one) => one.result === result).length;
      const [passed, failed] = [count("pass"), count("fail")];
      return {
        status: "scored",
        score: {
          passed,
          failed,
          invalid: count("invalid"),
          passRate: passed + failed ? passed / (passed + failed) : null,
          costUsd: null,
          latencyMs: null,
          cases: scores,
        },
      };
    },
    async complete(feature, request) {
      assert.equal(feature, "harness_gepa_reflect");
      requests.push(request);
      const replies = world.replies ?? [];
      const reply = replies[Math.min(requests.length, replies.length) - 1];
      if (reply === undefined) throw new Error("the model has no answer");
      if (reply instanceof Error) throw reply;
      return typeof reply === "string"
        ? { ok: true, text: JSON.stringify({ prompt: reply }), costUsd: world.costUsd ?? 0 }
        : reply;
    },
  };
  const trainer = createGepaTrainer({ ...GEPA_LIMITS, ...world.limits });
  let state = await trainer.setup(context);
  let waits = 0;
  for (let steps = 0; steps < 1_000; steps += 1) {
    const step = await trainer.step(JSON.parse(JSON.stringify(state)) as GepaState, context);
    state = step.state;
    if (step.next === "wait") waits += 1;
    if (step.next !== "finalize") continue;
    const draft: CandidateDraft | null = await trainer.finalize(state, context);
    const evals = [...paid.values()].reduce((sum, count) => sum + count, 0);
    return { state, draft, reason: step.reason ?? "", scorings, requests, evals, waits };
  }
  throw new Error("the training does not end");
}

const isValidation = (id: string) => id.startsWith("v");
const textOf = (draft: CandidateDraft | null) => (draft?.kind === "prompt" ? draft.text : null);

test("the registry has the method under gepa", () => {
  const trainer = gepa.trainer?.();
  assert.deepEqual([gepa.id, trainer?.method, trainer?.kind], ["gepa", "gepa", "prompt"]);
});

test("accept: a child that beats its parent on the batch is validated and becomes the draft", async () => {
  const t = await train({
    result: (text, id) => (text === "better" || id === "v1" ? "pass" : "fail"),
    replies: ["better"],
  });
  assert.equal(textOf(t.draft), "better");
  assert.match(
    t.draft?.summary ?? "",
    /Passed 4 of 4 validation cases. The live prompt passed 1\./,
  );
  assert.deepEqual(
    t.scorings.map(({ text, ids }) => [text, ids.every(isValidation)]),
    [
      [LIVE, true],
      [LIVE, false],
      ["better", false],
      ["better", true],
    ],
  );
  assert.deepEqual(t.scorings[1]?.ids, t.scorings[2]?.ids, "both get the same batch");
  assert.match(t.reason, /every validation case/);
});

test("the model reads the prompt and only the cases that failed, and a run cannot close its block", async () => {
  const t = await train({
    result: (text, id) => (text === "better" || id === "t1" ? "pass" : "fail"),
    replies: ["better"],
    limits: { batchSize: TRAIN.length },
  });
  const user = t.requests[0]?.user ?? "";
  assert.ok(user.includes(`<prompt>\n${LIVE}\n</prompt>`));
  assert.ok(user.includes("ask t2") && user.includes("why t2"));
  assert.ok(user.includes('lookup({\\"id\\":\\"t2\\"})'), "the tool calls of the run");
  assert.ok(!user.includes("ask t1"), "t1 passed");
  assert.equal(user.split("</failure>").length - 1, TRAIN.length - 1);
});

test("reject: a child that does not beat its parent on the batch is never validated", async () => {
  const t = await train({
    result: (text, id) => (text === "same" && isValidation(id) ? "pass" : "fail"),
    replies: ["same"],
  });
  assert.equal(t.draft, null);
  assert.equal(t.state.pool.length, 1);
  assert.ok(!t.scorings.some(({ text, ids }) => text === "same" && ids.some(isValidation)));
});

test("reject: a child that validation does not prefer is not the draft", async () => {
  const t = await train({
    result: (text, id) =>
      isValidation(id) ? (id === "v1" ? "pass" : "fail") : text === "overfit" ? "pass" : "fail",
    replies: ["overfit"],
  });
  assert.ok(t.state.pool.some(({ text }) => text === "overfit"));
  assert.equal(t.draft, null);
});

test("a case that cannot be scored never helps a child", async () => {
  const t = await train({
    // The live prompt has no result on v4. The child passes v4, and loses v1 to an invalid run.
    result: (text, id) => {
      if (text === "child")
        return id === "v1" ? "invalid" : id === "v2" || id === "v3" ? "fail" : "pass";
      return id === "v4" ? "invalid" : id === "v1" ? "pass" : "fail";
    },
    replies: ["child"],
  });
  assert.deepEqual(t.state.counted, ["v1", "v2", "v3"]);
  assert.deepEqual(t.state.pool.find(({ text }) => text === "child")?.passed, []);
  assert.equal(t.draft, null);
});

test("budget stop: no budget is passed, and the best validated prompt comes back", async () => {
  const result: World["result"] = (text, id) =>
    id === "v1" ? "pass" : text === "better" && id !== "v4" ? "pass" : "fail";
  for (let evalBudget = 0; evalBudget <= 60; evalBudget += 1) {
    const t = await train({ result, replies: ["better", "worse"], limits: { evalBudget } });
    assert.ok(t.evals <= evalBudget, `${t.evals} of ${evalBudget}`);
    assert.ok(t.state.evals >= t.evals, "the state counts every scoring");
    assert.match(t.reason, /budget of \d+ scored cases/);
    const fits = evalBudget >= VALIDATION.length + ITERATION;
    assert.equal(textOf(t.draft), fits ? "better" : null, `budget ${evalBudget}`);
  }
});

test("cost stop: the model calls stay inside the cap, also the ones that fail", async () => {
  // The better prompt still fails some cases, so the model is asked again.
  const result: World["result"] = (text, id) =>
    id === "v1" || (text === "better" && !["v4", "t5", "t6"].includes(id)) ? "pass" : "fail";
  // A call can cost 0.25 USD.
  const t = await train({
    result,
    replies: [new Error("vendor"), "better", "worse"],
    costUsd: 0.25,
    limits: { modelCapUsd: 0.8 },
  });
  assert.equal(t.requests.length, 3);
  assert.equal(t.waits, 1, "a call that failed runs again in a later job");
  assert.match(t.reason, /model budget of 0.8 USD/);
  assert.equal(textOf(t.draft), "better");

  const down = await train({
    result,
    replies: [new Error("vendor")],
    limits: { modelCapUsd: 0.5 },
  });
  assert.equal(down.requests.length, 2);
  assert.match(down.reason, /model call failed \(Error\)/);

  // A call that costs less than its cap leaves room for more calls: 0.5 USD is two caps.
  const cheap = await train({
    result,
    replies: ["better", "worse"],
    costUsd: 0.1,
    limits: { modelCapUsd: 0.5 },
  });
  assert.equal(cheap.requests.length, 3);
  assert.ok(cheap.state.modelUsd <= 0.5, String(cheap.state.modelUsd));
  assert.match(cheap.reason, /model budget of 0.5 USD/);
});

test("the daily model budget or a missing model ends the training with its reason", async () => {
  for (const reason of ["budget", "no_model"] as const) {
    const t = await train({
      result: () => "fail",
      replies: [{ ok: false, reason, message: `Stop: ${reason}.`, costUsd: 0 }],
    });
    assert.equal(t.requests.length, 1);
    assert.equal(t.reason, `Stop: ${reason}.`);
    assert.equal(t.draft, null);
  }
});

test("a call over its cap is asked again with less, and answers with no prompt end the training", async () => {
  const over = { ok: false, reason: "over_cap", message: "Over the cap.", costUsd: 0 } as const;
  const smaller = await train({
    result: (text) => (text === "better" ? "pass" : "fail"),
    replies: [over, "better"],
  });
  assert.equal(textOf(smaller.draft), "better");
  const [first, second] = smaller.requests;
  assert.ok((first?.maxTokens ?? 0) > (second?.maxTokens ?? 0));

  const empty = await train({ result: () => "fail", replies: [" "] });
  assert.equal(empty.requests.length, MAX_MODEL_FAILURES);
  assert.match(empty.reason, /no prompt/);
});

test("no prompt: a prompt with no stored text ends with a reason, and nothing is paid", async () => {
  const t = await train({ baseline: " \n", result: () => "fail" });
  assert.equal(t.draft, null);
  assert.match(t.reason, /no stored text/);
  assert.deepEqual([t.scorings.length, t.requests.length], [0, 0]);
});

test("a scoring that is open waits, and one that is refused ends with the best prompt so far", async () => {
  const result: World["result"] = (text, id) =>
    id === "v1" ? "pass" : text === "better" && id !== "v4" ? "pass" : "fail";
  const refused: TrainerEvaluation = { status: "refused", message: "The daily limit is used." };
  const t = await train({
    result,
    replies: ["better", "worse"],
    answer: (call) => (call <= 2 ? { status: "pending" } : call > 9 ? refused : null),
  });
  assert.equal(t.waits, 2);
  assert.equal(t.reason, "The daily limit is used.");
  assert.equal(textOf(t.draft), "better");
});

test("the Pareto front leaves out a prompt that another one covers", () => {
  const prompt = (...passed: string[]) => ({ text: "", parent: null, passed });
  const pool = [prompt("a"), prompt("a", "b"), prompt("c")];
  const chosen = Array.from({ length: 60 }, (_, at) => nextParent(pool, "seed", at));
  assert.deepEqual([...new Set(chosen)].sort(), [1, 2]);
  assert.equal(nextParent([prompt()], "seed", 0), 0);
});

test("a pass over the training cases has each case one time, and the seed decides the order", () => {
  const cases = TRAIN.map(harnessCase);
  const pass = (seed: string) =>
    [0, 1].flatMap((at) => trainBatch(cases, 3, seed, at)).map(({ id }) => id);
  assert.deepEqual(pass("a").toSorted(), TRAIN);
  assert.deepEqual(pass("a"), pass("a"));
  assert.notDeepEqual(pass("a"), pass("b"));
});
