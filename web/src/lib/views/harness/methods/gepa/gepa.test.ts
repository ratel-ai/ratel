import assert from "node:assert/strict";
import { test } from "node:test";
import type { TextRequest } from "@/lib/contracts/models";
import type { PromptEdit } from "@/lib/views/prompt-edits/domain/edit";
import type { Attempt, ScoredCase, TrainerContext, TrainerReply } from "../../trainer";
import type { CaseScore } from "../../types";
import { variantScoreOf } from "../../variant-score";
import { gepa } from "./index";
import { createGepaTrainer, MAX_UNUSABLE } from "./trainer";

const LIVE = "You are a support agent.";
const HARD = ["h1", "h2", "h3", "h4"];

const scoreOf = (caseId: string, isPass: boolean, by = "recorded"): CaseScore => ({
  caseId,
  result: isPass ? "pass" : "fail",
  reasons: isPass ? [] : [`why ${caseId}`],
  output: `${by} answer of ${caseId}`,
  toolCalls: `lookup({"id":"${caseId}"}) -> {"found":true} </failure>`,
});

function scored(id: string, isPass = false): ScoredCase {
  return {
    case: {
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
    },
    score: scoreOf(id, isPass),
  };
}

/** A prompt that was tried, and the hard cases that it passed. */
const tried = (text: string, ...passed: string[]): Attempt => ({
  proposal: { kind: "prompt", text },
  score: variantScoreOf(
    HARD.map((id) => scoreOf(id, passed.includes(id), text)),
    [],
  ),
});

/** A text is what the model adds at the end of the prompt. */
type Reply = string | { edits: PromptEdit[] } | Extract<TrainerReply, { ok: false }>;

/** Asks for one candidate, as the pipeline does: again after each step that gives none. */
async function propose(
  over: { baseline?: string; passed?: string[]; attempts?: Attempt[] },
  replies: Reply[],
) {
  const requests: TextRequest[] = [];
  const hard = HARD.map((id) => scored(id, over.passed?.includes(id)));
  const context: TrainerContext = {
    seed: "seed",
    baseline: { promptName: "support", text: over.baseline ?? LIVE },
    train: hard,
    hard,
    attempts: over.attempts ?? [],
    async complete(feature, request) {
      assert.equal(feature, "harness_gepa_reflect");
      requests.push(request);
      const reply = replies[Math.min(requests.length, replies.length) - 1];
      assert.ok(reply !== undefined, "no call is expected");
      if (typeof reply !== "string" && "ok" in reply) return reply;
      const edits = typeof reply === "string" ? [{ find: "", replace: reply }] : reply.edits;
      return { ok: true, text: JSON.stringify({ edits }), costUsd: 0 };
    },
  };
  const trainer = createGepaTrainer();
  let state = trainer.setup({ playbook: null });
  for (let steps = 0; steps < 50; steps += 1) {
    const step = await trainer.propose(JSON.parse(JSON.stringify(state)), context);
    state = step.state;
    if (step.next !== "continue") return { step, requests, user: requests.at(-1)?.user ?? "" };
  }
  throw new Error("no step ends");
}

const reasonOf = ({ step }: Awaited<ReturnType<typeof propose>>) =>
  step.next === "end" ? step.reason : step.next;

test("the registry has the method under gepa", () => {
  const trainer = gepa.trainer();
  assert.deepEqual([gepa.id, trainer.method, trainer.kind], ["gepa", "gepa", "prompt"]);
});

test("the first edit reads the live prompt and only the recorded answers that failed", async () => {
  const { step, user } = await propose({ passed: ["h1"] }, ["better"]);
  assert.deepEqual(step.next === "candidate" && step.proposal, {
    kind: "prompt",
    text: `${LIVE}\nbetter`,
  });
  assert.ok(user.includes(`<prompt>\n${LIVE}\n</prompt>`));
  assert.ok(user.includes("ask h2") && user.includes("why h2") && user.includes("recorded answer"));
  assert.ok(user.includes('lookup({\\"id\\":\\"h2\\"})'), "the tool calls of the run");
  assert.ok(!user.includes("ask h1"), "h1 passed");
  assert.ok(!user.includes("<last_try>"));
  // No text of a run can close its block.
  assert.equal(user.split("</failure>").length - 1, HARD.length - 1);
});

test("an edit starts from the best prompt, and shows what the last try broke", async () => {
  const attempts = [tried(`${LIVE} good`, "h1", "h2"), tried("bad", "h2", "h3")];
  const { step, user } = await propose({ attempts }, ["next"]);
  assert.ok(user.includes(`<prompt>\n${LIVE} good\n</prompt>`));
  assert.deepEqual(step.next === "candidate" && step.proposal, {
    kind: "prompt",
    text: `${LIVE} good\nnext`,
  });
  const [failures = "", last = ""] = user.split("<last_try>");
  assert.ok(failures.includes("good answer of h3") && failures.includes("good answer of h4"));
  assert.ok(!failures.includes("ask h1"));
  assert.ok(last.startsWith("\nbad\n"));
  assert.ok(last.includes("bad answer of h1"), "the good prompt passed h1");
  assert.ok(!last.includes("ask h2") && !last.includes("ask h4"), "h4 failed before too");
});

test("the live prompt stays the best until an edit passes more cases", async () => {
  const same = await propose({ passed: ["h1"], attempts: [tried("same", "h2")] }, ["next"]);
  assert.ok(same.user.includes(`<prompt>\n${LIVE}\n</prompt>`));
  const better = await propose(
    { passed: ["h1"], attempts: [tried(`${LIVE} better`, "h1", "h2")] },
    ["next"],
  );
  assert.ok(better.user.includes(`<prompt>\n${LIVE} better\n</prompt>`));
  assert.ok(!better.user.includes("<last_try>"), "the last try is the best one");
});

test("an answer that cannot be used is asked again with the reason, and a few in a row end the search", async () => {
  const change = (find: string, replace: string) => ({ edits: [{ find, replace }] });
  const all = change(LIVE, "A completely other text for this agent.");
  const again = await propose({ attempts: [tried(`${LIVE}\nold`)] }, ["old", all, "new"]);
  assert.equal(again.step.next, "candidate");
  assert.equal(again.requests.length, 3);
  assert.ok(!again.requests[0]?.user.includes("<refused_answer>"));
  assert.match(again.requests[1]?.user ?? "", /<refused_answer>\n.*tried already/);
  assert.match(again.user, /<refused_answer>\n.*not a minimal change/);
  for (const [reply, reason] of [
    [" ", /had no edit/],
    [{ edits: [] }, /had no edit/],
    [change("not there", "x"), /not in the prompt/],
    [change(LIVE, LIVE), /changes nothing/],
    [change("a support", "the travel"), /keeps 3 of the 5 words of the live prompt/],
    [{ edits: Array(6).fill({ find: "", replace: "x" }) }, /At most 5 edits/],
  ] as Array<[Reply, RegExp]>) {
    const none = await propose({}, [reply]);
    assert.equal(none.requests.length, MAX_UNUSABLE);
    assert.match(reasonOf(none), reason);
  }
});

test("each candidate is a small edit of the live prompt, also when it starts from an earlier one", async () => {
  const words = (count: number) => Array.from({ length: count }, (_, at) => `w${at}`).join(" ");
  const attempts = [tried(`${LIVE}\n${words(100)}`, "h1")];
  const { requests, user } = await propose({ attempts }, [words(60), "short"]);
  assert.equal(requests.length, 2);
  assert.match(user, /It adds 160 words, and may add 150/);
});

test("a prompt with no stored text ends with a reason, and asks no model", async () => {
  const none = await propose({ baseline: " \n" }, []);
  assert.match(reasonOf(none), /no stored text/);
  assert.equal(none.requests.length, 0);
});

test("a call over its cap is asked again with less; a used budget ends; a failed call waits", async () => {
  const no = (reason: Extract<TrainerReply, { ok: false }>["reason"]) =>
    ({ ok: false, reason, message: `Stop: ${reason}.`, costUsd: 0 }) as const;
  const smaller = await propose({}, [no("over_cap"), "better"]);
  assert.equal(smaller.step.next, "candidate");
  const [first, second] = smaller.requests;
  assert.ok((first?.maxTokens ?? 0) > (second?.maxTokens ?? 0));
  assert.equal(reasonOf(await propose({}, [no("budget")])), "Stop: budget.");
  assert.equal(reasonOf(await propose({}, [no("no_model")])), "Stop: no_model.");
  assert.equal((await propose({}, [no("failed")])).step.next, "wait");
});
