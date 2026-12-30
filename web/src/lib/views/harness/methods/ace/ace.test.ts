import assert from "node:assert/strict";
import { test } from "node:test";
import type { TextRequest } from "@/lib/contracts/models";
import type { HarnessFeatureId } from "@/lib/readings/models/features";
import { playbookSchema } from "../../playbook";
import {
  BASELINE,
  type TrainerContext,
  type TrainerEvaluation,
  type TrainerReply,
} from "../../trainer";
import type { CaseScore, HarnessCase, HarnessVariant, Playbook } from "../../types";
import { HARNESS_METHODS } from "../index";
import {
  applyEdit,
  applyEdits,
  type EditedPlaybook,
  MAX_ITEMS,
  MAX_LESSON_CHARS,
  MAX_PLAYBOOK_BYTES,
  removals,
} from "./edits";
import {
  type AceState,
  createAceTrainer,
  EVAL_BUDGET,
  MAX_MODEL_ERRORS,
  MODEL_BUDGET_USD,
} from "./trainer";

const EMPTY: EditedPlaybook = { playbook: { items: [] }, nextId: 1 };
const add = (text: string) => ({ op: "add" as const, text });
const texts = ({ items }: Playbook) => items.map(({ text }) => text);

test("add makes one item with an id that never comes back, and leaves out a known lesson", () => {
  const two = applyEdits(EMPTY, [add("Look it up."), add("Ask  first."), add("look it up")]);
  assert.deepEqual(two.playbook.items, [
    { id: "ace-1", text: "Look it up.", helpful: 0, harmful: 0 },
    { id: "ace-2", text: "Ask first.", helpful: 0, harmful: 0 },
  ]);
  const again = applyEdits(two, [{ op: "remove", id: "ace-2" }, add("Say the date.")]);
  assert.deepEqual(
    again.playbook.items.map(({ id }) => id),
    ["ace-1", "ace-3"],
  );
});

test("count raises one counter of one item, and an unknown id changes nothing", () => {
  const two = applyEdits(EMPTY, [add("A."), add("B.")]);
  const counted = applyEdit(two, { op: "count", id: "ace-2", counter: "helpful" });
  assert.deepEqual(counted.playbook.items, [
    two.playbook.items[0],
    { id: "ace-2", text: "B.", helpful: 1, harmful: 0 },
  ]);
  assert.equal(applyEdit(two, { op: "count", id: "ace-9", counter: "harmful" }), two);
  assert.equal(applyEdit(two, { op: "remove", id: "ace-9" }), two);
});

test("an item is removed when its harmful count wins, not when the counts are equal", () => {
  const item = (id: string, helpful: number, harmful: number) => ({
    id,
    text: id,
    helpful,
    harmful,
  });
  const items = [item("good", 2, 1), item("even", 1, 1), item("bad", 1, 2)];
  assert.deepEqual(removals({ items }), [{ op: "remove", id: "bad" }]);
});

test("the playbook stays within its limits, and fits what a candidate may hold", () => {
  const many = Array.from({ length: MAX_ITEMS + 20 }, (_, n) => add(`Lesson ${n}.`));
  assert.equal(applyEdits(EMPTY, many).playbook.items.length, MAX_ITEMS);
  // Three bytes a character.
  const long = Array.from({ length: MAX_ITEMS }, (_, n) => add(`${n}${"語".repeat(200)}`));
  const { playbook } = applyEdits(EMPTY, long);
  assert.ok(Buffer.byteLength(texts(playbook).join("")) <= MAX_PLAYBOOK_BYTES);
  assert.ok(playbook.items.length > 1);
  playbookSchema.parse(playbook);
  assert.equal(applyEdit(EMPTY, add("x".repeat(MAX_LESSON_CHARS + 1))), EMPTY);
});

function harnessCase(id: string, text = true): HarnessCase {
  return {
    id,
    sessionId: id,
    endedAt: new Date(0),
    failed: false,
    evalCaseId: text ? id : null,
    content: text
      ? { input: `ask of ${id}`, earlierTurns: [], toolFixtures: [], expectedOutput: null }
      : null,
    recordedOutput: null,
  };
}

const many = (prefix: string, count: number) =>
  Array.from({ length: count }, (_, n) => harnessCase(`${prefix}${n}`));

type World = {
  train?: HarnessCase[];
  validation?: HarnessCase[];
  text?: string;
  /** The fake evaluator: the result of one case with these lessons. */
  result?: (id: string, lessons: string[]) => CaseScore["result"];
  /** The fake model. */
  reply?: (feature: HarnessFeatureId, request: TextRequest, call: number) => unknown;
  /** What an answer costs. */
  costUsd?: number;
  evaluation?: (call: number) => TrainerEvaluation | null;
};

/** Trains to the end in a fake context. The state goes through JSON, as it does between two jobs. */
async function trainAce(world: World) {
  const train = world.train ?? many("t", 8);
  const validation = world.validation ?? many("v", 4);
  const saw = {
    evaluated: [] as Array<{ ids: string[]; lessons: string[] }>,
    calls: [] as Array<{ feature: HarnessFeatureId; request: TextRequest }>,
    playbooks: [] as Playbook[],
    waits: 0,
  };
  const scoredCases = () =>
    saw.evaluated.reduce((sum, { ids, lessons }) => sum + (lessons.length ? ids.length : 0), 0);
  let asked = 0;
  const context: TrainerContext = {
    runId: "run",
    projectId: "project",
    seed: "seed",
    baseline: { promptName: "support", text: world.text ?? "You are a support agent." },
    train,
    validation,
    recorded: (cases) => context.evaluate(cases, BASELINE),
    async evaluate(cases, variant: HarnessVariant) {
      asked += 1;
      const given = world.evaluation?.(asked);
      if (given) return given;
      assert.equal(variant.prompt, null, "ACE changes no prompt");
      const lessons = variant.playbook ? texts(variant.playbook) : [];
      saw.evaluated.push({ ids: cases.map(({ id }) => id), lessons });
      const scores = cases.map(
        ({ id }): CaseScore => ({
          caseId: id,
          result: world.result?.(id, lessons) ?? "fail",
          reasons: [`why ${id}`],
          output: null,
          toolCalls: `lookup({"id":"${id}"}) -> {"found":true}`,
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
    async complete(feature, request): Promise<TrainerReply> {
      saw.calls.push({ feature, request });
      const reply = world.reply?.(feature, request, saw.calls.length);
      if (reply && typeof reply === "object" && "ok" in reply) return reply as TrainerReply;
      return { ok: true, text: JSON.stringify(reply ?? {}), costUsd: world.costUsd ?? 0 };
    },
  };
  const trainer = createAceTrainer();
  let state = await trainer.setup(context);
  for (let steps = 0; steps < 1_000; steps += 1) {
    const step = await trainer.step(JSON.parse(JSON.stringify(state)) as AceState, context);
    state = step.state;
    saw.playbooks.push(state.playbook);
    if (step.next === "wait") saw.waits += 1;
    if (step.next === "finalize") {
      const draft = await trainer.finalize(state, context);
      assert.ok(!draft || draft.kind === "playbook");
      return { state, draft, ...saw, scoredCases: scoredCases() };
    }
  }
  throw new Error("the training does not end");
}

/** Teaches lesson 1, 2, 3… : a new one in each batch. */
function numbered() {
  let lesson = 0;
  return (feature: HarnessFeatureId) => {
    if (feature === "harness_ace_reflect") {
      return { lessons: ["Something."], helpful: [], harmful: [] };
    }
    lesson += 1;
    return { add: [`Lesson ${lesson}.`] };
  };
}

test("ace is registered with a trainer of a playbook", () => {
  const trainer = HARNESS_METHODS.ace.trainer?.();
  assert.equal(trainer?.method, "ace");
  assert.equal(trainer?.kind, "playbook");
});

test("a project with no prompt text gets a playbook with ids and counters", async () => {
  const run = await trainAce({
    text: "",
    result: (_id, lessons) => (lessons.length > 0 ? "pass" : "fail"),
    reply: (feature, { user }) =>
      feature === "harness_ace_curate"
        ? { add: ["Look up the order first."] }
        : {
            lessons: ["Look up the order."],
            helpful: user.includes("[ace-1]") ? ["ace-1"] : [],
            harmful: [],
          },
  });
  assert.deepEqual(run.draft?.kind === "playbook" ? run.draft.playbook.items : null, [
    { id: "ace-1", text: "Look up the order first.", helpful: 4, harmful: 0 },
  ]);
  assert.match(run.draft?.summary ?? "", /^1 lesson\. Passes 4 of 4 .* baseline passes 0 of 4\.$/);
  assert.ok(run.calls.every(({ request }) => !request.user.includes("<prompt>")));
  const read = run.calls[0]?.request.user ?? "";
  assert.ok(read.includes("why t"), "the Reflector reads the result");
  assert.match(read, /<tool_calls>\nlookup\(\{"id":"t\d+"\}\) -> \{"found":true\}\n<\/tool_calls>/);
});

test("each step changes the playbook by single items: what stays is never rewritten", async () => {
  const run = await trainAce({
    train: many("t", 12),
    // The harmful verdict removes the second lesson.
    reply: (feature, { user }, call) => {
      if (feature === "harness_ace_curate") return { add: [`Lesson of call ${call}.`] };
      return {
        lessons: ["New."],
        helpful: ["ace-1"],
        harmful: user.includes("[ace-2]") ? ["ace-2", "ace-99"] : [],
      };
    },
  });
  let removed = 0;
  run.playbooks.reduce((before, after) => {
    const old = new Map(before.items.map((item) => [item.id, item]));
    const kept = after.items.filter(({ id }) => old.has(id));
    for (const { id, text } of kept) assert.equal(text, old.get(id)?.text);
    const gone = before.items.length - kept.length;
    removed += gone;
    assert.ok(gone + (after.items.length - kept.length) <= 1, "one item for one step");
    return after;
  });
  assert.equal(removed, 1);
  assert.ok(run.playbooks.at(-1)?.items.some(({ id, helpful }) => id === "ace-1" && helpful > 1));
});

test("the candidate is the playbook that scored best, not the last one", async () => {
  const run = await trainAce({
    train: many("t", 24),
    // Best with 4 lessons, and worse with more.
    result: (id, lessons) => {
      const passes = lessons.length === 4 ? 3 : lessons.length === 2 ? 2 : 1;
      return id.startsWith("v") && Number(id.slice(1)) < passes ? "pass" : "fail";
    },
    reply: numbered(),
  });
  assert.equal(run.draft?.kind === "playbook" && run.draft.playbook.items.length, 4);
  assert.ok(run.state.playbook.items.length > 4);
});

test("a playbook that is not better than the baseline is no candidate", async () => {
  const run = await trainAce({
    result: (id, lessons) => (id === (lessons.length ? "v1" : "v0") ? "pass" : "fail"),
    reply: numbered(),
  });
  assert.equal(run.draft, null);
});

test("a case that could not be scored is no win", async () => {
  const run = await trainAce({
    result: (id, lessons) => {
      if (id.startsWith("t")) return "fail";
      if (lessons.length === 0) return id === "v0" ? "pass" : "fail";
      return id === "v0" ? "pass" : "invalid"; // A pass rate of 100%, on one case.
    },
    reply: numbered(),
  });
  assert.equal(run.draft, null);
});

test("the training stops at its eval budget, with every playbook scored", async () => {
  const run = await trainAce({
    train: many("t", 50),
    validation: many("v", 40),
    result: (id, lessons) => (Number(id.slice(1)) < lessons.length ? "pass" : "fail"),
    reply: numbered(),
  });
  assert.equal(run.state.stopped, "eval_budget");
  // The baseline and the first batch are recorded answers. Three rounds of batches and a scoring fit.
  assert.equal(run.scoredCases, 4 + 40 + 2 * (4 + 4 + 40));
  assert.ok(run.scoredCases <= EVAL_BUDGET);
  assert.equal(run.state.evalCases, run.scoredCases);
  assert.deepEqual(run.evaluated.at(-1)?.lessons, texts(run.state.playbook));
  assert.equal(run.draft?.kind, "playbook");
});

test("the training stops at its model cost cap, and at the daily budget", async () => {
  const cases = { train: many("t", 60), validation: many("v", 3) };
  // A call can cost 0.15 USD. A round is five calls, and it starts only when all of it fits.
  const calls: number[] = [];
  for (const costUsd of [0.15, 0.06]) {
    const run = await trainAce({ ...cases, costUsd, reply: numbered() });
    assert.equal(run.state.stopped, "model_budget");
    const spent = run.calls.length * costUsd;
    assert.ok(Math.abs(run.state.modelUsd - spent) < 1e-9, "a call counts as what it cost");
    assert.ok(spent <= MODEL_BUDGET_USD && spent > MODEL_BUDGET_USD - 5 * 0.15, String(spent));
    calls.push(run.calls.length);
  }
  assert.ok((calls[1] ?? 0) > 2 * (calls[0] ?? 0), "cheap calls leave room for more");

  const learned = numbered();
  const failedOnce = await trainAce({
    result: (_id, lessons) => (lessons.length ? "pass" : "fail"),
    reply: (feature, _request, call) => {
      if (call === 1) throw new Error("503");
      return learned(feature);
    },
  });
  assert.equal(failedOnce.state.modelUsd, 0.15, "a call that failed counts as its cap");

  const daily = await trainAce({
    result: (_id, lessons) => (lessons.length ? "pass" : "fail"),
    reply: (feature, _request, call) =>
      call > 5 ? { ok: false, reason: "budget", message: "", costUsd: 0 } : numbered()(feature),
  });
  assert.equal(daily.state.stopped, "model_budget");
  assert.equal(daily.calls.length, 6);
  assert.equal(daily.draft?.kind, "playbook", "what it learned before is scored and kept");
});

test("nothing is learned when the baseline passes, when nothing has text, or without a score", async () => {
  const passes = await trainAce({ result: () => "pass" });
  assert.equal(passes.state.stopped, "nothing_to_gain");
  const blind = await trainAce({ train: [harnessCase("t", false)] });
  assert.equal(blind.state.stopped, "no_text");
  const invalid = await trainAce({ result: () => "invalid" });
  assert.equal(invalid.state.stopped, "no_valid_case");
  const refused = await trainAce({ evaluation: () => ({ status: "refused", message: "" }) });
  assert.equal(refused.state.stopped, "eval_refused");
  for (const { draft, calls } of [passes, blind, invalid, refused]) {
    assert.equal(draft, null);
    assert.equal(calls.length, 0);
  }
});

test("a scoring that waits is asked again and counts one time", async () => {
  const run = await trainAce({
    evaluation: (call) => (call % 2 ? { status: "pending" } : null),
    reply: numbered(),
  });
  assert.ok(run.waits > 2);
  assert.equal(run.state.evalCases, run.scoredCases);
});

test("an answer that cannot be used is skipped, and a vendor that fails ends the training", async () => {
  const learned = numbered();
  const odd = await trainAce({
    result: (_id, lessons) => (lessons.length ? "pass" : "fail"),
    reply: (feature, _request, call) => {
      if (call === 1) return { ok: true, text: "not json", costUsd: 0 };
      if (call === 2) return { ok: false, reason: "cut_off", message: "", costUsd: 0 };
      return learned(feature);
    },
  });
  assert.equal(odd.state.skipped, 2);
  assert.equal(odd.draft?.kind, "playbook");

  let calls = 0;
  const down = trainAce({
    reply: () => {
      calls += 1;
      throw new Error("503");
    },
  });
  await assert.rejects(down, (error: Error) => error.constructor.name === "ModelCallsFailed");
  assert.equal(calls, MAX_MODEL_ERRORS);
  await assert.rejects(
    trainAce({
      reply: () => ({ ok: false, reason: "no_model", message: "No model.", costUsd: 0 }),
    }),
    /No model/,
  );
});
