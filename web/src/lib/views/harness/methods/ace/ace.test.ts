import assert from "node:assert/strict";
import { test } from "node:test";
import type { TextRequest } from "@/lib/contracts/models";
import type { HarnessFeatureId } from "@/lib/readings/models/features";
import { playbookSchema } from "../../playbook";
import type { ScoredCase, TrainerContext, TrainerReply } from "../../trainer";
import type { Playbook } from "../../types";
import { HARNESS_METHODS } from "../index";
import { addLessons, MAX_ITEMS, MAX_LESSON_CHARS, MAX_PLAYBOOK_BYTES } from "./edits";
import { BATCH, createAceTrainer } from "./trainer";

const EMPTY: Playbook = { items: [] };
const texts = ({ items }: Playbook) => items.map(({ text }) => text);

test("each new lesson is one item with its own id, and a known lesson is left out", () => {
  const two = addLessons(EMPTY, ["Look it up.", "Ask  first.", "look it up"]);
  assert.deepEqual(two.items, [
    { id: "ace-1", text: "Look it up.", helpful: 0, harmful: 0 },
    { id: "ace-2", text: "Ask first.", helpful: 0, harmful: 0 },
  ]);
  const three = addLessons(two, ["Say the date."]);
  assert.deepEqual(three.items.slice(0, 2), two.items, "what is there is never rewritten");
  assert.equal(three.items[2]?.id, "ace-3");
});

test("the playbook stays within its limits, and fits what a candidate may hold", () => {
  const many = Array.from({ length: MAX_ITEMS + 20 }, (_, n) => `Lesson ${n}.`);
  assert.equal(addLessons(EMPTY, many).items.length, MAX_ITEMS);
  // Three bytes a character.
  const long = Array.from({ length: MAX_ITEMS }, (_, n) => `${n}${"語".repeat(200)}`);
  const playbook = addLessons(EMPTY, long);
  assert.ok(Buffer.byteLength(texts(playbook).join("")) <= MAX_PLAYBOOK_BYTES);
  assert.ok(playbook.items.length > 1);
  playbookSchema.parse(playbook);
  assert.deepEqual(addLessons(EMPTY, ["x".repeat(MAX_LESSON_CHARS + 1)]), EMPTY);
});

function scored(id: string, isPass = false, hasText = true): ScoredCase {
  return {
    case: {
      id,
      sessionId: id,
      endedAt: new Date(0),
      failed: false,
      evalCaseId: id,
      content: hasText
        ? { input: `ask of ${id}.`, earlierTurns: [], toolFixtures: [], expectedOutput: null }
        : null,
      recordedOutput: null,
    },
    score: {
      caseId: id,
      result: isPass ? "pass" : "fail",
      reasons: [`why ${id}`],
      output: "An answer.",
      toolCalls: `lookup({"id":"${id}"}) -> {"found":true}`,
    },
  };
}

const failed = (count: number) => Array.from({ length: count }, (_, n) => scored(`f${n}`));

type World = {
  train: ScoredCase[];
  text?: string;
  /** The live playbook. */
  live?: Playbook;
  /** The fake model. Default: one lesson for each case, and a new one for each batch. */
  reply?: (feature: HarnessFeatureId, request: TextRequest, call: number) => unknown;
};

/** Asks for candidates until the method ends. The state goes through JSON, as between two jobs. */
async function run({ train, text = "You are a support agent.", reply, live }: World) {
  const calls: Array<{ feature: HarnessFeatureId; user: string }> = [];
  const answer =
    reply ??
    ((feature, _request, call) =>
      feature === "harness_ace_reflect" ? { lessons: ["New."] } : { add: [`Lesson ${call}.`] });
  const context: TrainerContext = {
    seed: "seed",
    baseline: { promptName: null, text },
    train,
    hard: [],
    attempts: [],
    async complete(feature, request): Promise<TrainerReply> {
      calls.push({ feature, user: request.user });
      const one = answer(feature, request, calls.length);
      if (one && typeof one === "object" && "ok" in one) return one as TrainerReply;
      return { ok: true, text: JSON.stringify(one), costUsd: 0 };
    },
  };
  const trainer = createAceTrainer();
  const playbooks: Playbook[] = [];
  let state = trainer.setup({ playbook: live ?? null });
  let waits = 0;
  for (let steps = 0; steps < 500; steps += 1) {
    const step = await trainer.propose(JSON.parse(JSON.stringify(state)), context);
    state = step.state;
    if (step.next === "wait") waits += 1;
    if (step.next === "candidate" && step.proposal.kind === "playbook") {
      playbooks.push(step.proposal.playbook);
    }
    if (step.next === "end") return { calls, playbooks, waits, reason: step.reason };
  }
  throw new Error("the method does not end");
}

test("ace is registered with a trainer of a playbook", () => {
  const trainer = HARNESS_METHODS.ace.trainer();
  assert.deepEqual([trainer.method, trainer.kind], ["ace", "playbook"]);
});

test("each batch of recorded answers gives one candidate, longer than the one before", async () => {
  const t = await run({ train: failed(2 * BATCH + 1) });
  assert.deepEqual(
    t.playbooks.map(({ items }) => items.length),
    [1, 2, 3],
  );
  assert.deepEqual(t.playbooks[2]?.items.slice(0, 2), t.playbooks[1]?.items);
  const features = t.calls.map(({ feature }) => feature);
  assert.equal(features.indexOf("harness_ace_curate"), BATCH);
  assert.equal(features.length, 2 * BATCH + 1 + 3, "one call for each case and each batch");
  assert.match(t.reason, /read all recorded answers/);
});

test("the Reflector reads the recorded run, the failed ones first, and a case with no text is left out", async () => {
  const train = [scored("p0", true), ...failed(2), scored("x", false, false), scored("p1", true)];
  const { calls } = await run({ train, text: "" });
  const read = calls.filter(({ feature }) => feature === "harness_ace_reflect");
  const order = read.map(({ user }) => /ask of (\w+)/.exec(user)?.[1] ?? "");
  assert.deepEqual(order.slice(0, 2).sort(), ["f0", "f1"]);
  assert.deepEqual(order.slice(2).sort(), ["p0", "p1"]);
  const [first] = read;
  assert.ok(first?.user.includes("why f"), "the result of the recorded answer");
  assert.match(first.user, /<tool_calls>\nlookup\(\{"id":"f\d"\}\) -> \{"found":true\}\n/);
  assert.ok(!first.user.includes("<prompt>"), "the project has no prompt text");
});

test("a run goes on from the live playbook: its lessons stay, and the model does not add them again", async () => {
  const live = { items: [{ id: "ace-2", text: "Look it up.", helpful: 0, harmful: 0 }] };
  const { playbooks, calls } = await run({
    train: failed(BATCH),
    live,
    reply: (feature) =>
      feature === "harness_ace_reflect"
        ? { lessons: ["Say the date."] }
        : { add: ["Look it up", "Say the date."] },
  });
  assert.deepEqual(
    playbooks.map(({ items }) => items.map(({ id, text }) => [id, text])),
    [
      [
        ["ace-2", "Look it up."],
        ["ace-3", "Say the date."],
      ],
    ],
  );
  assert.ok(calls.every(({ user }) => user.includes("[ace-2] Look it up.")));
});

test("a batch with no new lesson is no candidate", async () => {
  const silent = await run({ train: failed(BATCH), reply: () => ({ lessons: [], add: [] }) });
  assert.deepEqual([silent.playbooks.length, silent.calls.length], [0, BATCH]);
  const known = await run({
    train: failed(2 * BATCH),
    reply: (feature) =>
      feature === "harness_ace_reflect" ? { lessons: ["A."] } : { add: ["Same."] },
  });
  assert.equal(known.playbooks.length, 1);
});

test("an answer that cannot be used is skipped, a failed call waits, a used budget ends", async () => {
  const no = (reason: string) => ({ ok: false, reason, message: `Stop: ${reason}.`, costUsd: 0 });
  const t = await run({
    train: failed(BATCH + 1),
    reply: (feature, _request, call) => {
      if (call === 1) return { ok: true, text: "not json", costUsd: 0 };
      if (call === 2) return no("cut_off");
      if (call === 3) return no("failed");
      return feature === "harness_ace_reflect" ? { lessons: ["New."] } : { add: [`${call}.`] };
    },
  });
  assert.deepEqual([t.playbooks.length, t.waits], [2, 1]);
  for (const reason of ["budget", "no_model"]) {
    const ended = await run({ train: failed(1), reply: () => no(reason) });
    assert.equal(ended.reason, `Stop: ${reason}.`);
  }
});
