import assert from "node:assert/strict";
import { test } from "node:test";
import { resolveConfig } from "@/config";
import {
  type ClosedQuestion,
  ClosedQuestionError,
  type ClosedQuestionsPort,
} from "@/lib/contracts/closed-questions";
import type { DecisionFraming, DecisionOption, DecisionResult } from "@/lib/contracts/models";
import {
  CLOSED_QUESTION_ABOUT,
  closedQuestionsOver,
  closedQuestionsPort,
  decisionClosedQuestions,
} from "./closed-questions";
import { DecisionCallError } from "./openai";

const YESNO: ClosedQuestion = { kind: "yesno", id: "done", instructions: "Was the work done?" };
const CHOICE: ClosedQuestion = {
  kind: "choice",
  id: "reaction",
  instructions: "How did the person take it?",
  options: [
    { option: "satisfied", description: "They thanked the agent." },
    { option: "corrects" },
  ],
};

interface Asked {
  query: string;
  options: readonly DecisionOption[];
  framing: DecisionFraming;
}

function chooser(answer: (asked: Asked) => DecisionResult | Error) {
  const asked: Asked[] = [];
  const choose = async (
    query: string,
    options: readonly DecisionOption[],
    framing: DecisionFraming,
  ): Promise<DecisionResult> => {
    const one = { query, options, framing };
    asked.push(one);
    const result = answer(one);
    if (result instanceof Error) throw result;
    return result;
  };
  return { asked, client: closedQuestionsOver(choose, "test-model") };
}

test("a yes/no question is a choice between yes and no; its probability is P(yes)", async () => {
  const { asked, client } = chooser(() => ({
    answer: { choice: "no", confidence: 0.8, probabilities: { yes: 0.2, no: 0.8 } },
    inputTokens: 40,
  }));
  const answer = await client.decide("the exchange", YESNO);
  assert.deepEqual(answer, { id: "done", answer: "no", probability: 0.2, reasoned: false });
  assert.deepEqual(
    asked[0]?.options.map((option) => option.id),
    ["yes", "no"],
  );
  assert.deepEqual(asked[0]?.framing, {
    about: CLOSED_QUESTION_ABOUT,
    question: "Was the work done?",
  });
  assert.equal(asked[0]?.query, "the exchange");
});

test("a choice question offers its options and answers with the chosen one's probability", async () => {
  const { asked, client } = chooser(() => ({
    answer: {
      choice: "corrects",
      confidence: 0.7,
      probabilities: { satisfied: 0.3, corrects: 0.7 },
    },
    inputTokens: 50,
  }));
  assert.deepEqual(await client.decide("x", CHOICE), {
    id: "reaction",
    answer: "corrects",
    probability: 0.7,
    reasoned: false,
  });
  assert.deepEqual(asked[0]?.options, [
    { id: "satisfied", does: "They thanked the agent." },
    { id: "corrects", does: "corrects" },
  ]);
});

test("a batch asks every question of every content in order, and counts every token", async () => {
  let n = 0;
  const { client } = chooser(({ query }) => {
    n += 1;
    if (query === "second" && n === 3) return new DecisionCallError("unreadable", "bad answer");
    return {
      answer: { choice: "yes", confidence: 0.9, probabilities: { yes: 0.9, no: 0.1 } },
      inputTokens: 10,
    };
  });
  const result = await client.decideBatch([
    { content: "first", questions: [YESNO, YESNO] },
    { content: "second", questions: [YESNO, YESNO] },
  ]);
  // The one the vendor could not read is empty; the rest stands.
  assert.deepEqual(
    result.answers.map((row) => row.map((answer) => answer?.answer ?? null)),
    [
      ["yes", "yes"],
      [null, "yes"],
    ],
  );
  assert.equal(result.inputTokens, 30);
  assert.equal(result.outputTokens, 0);
});

test("an abstention is an answer with no choice", async () => {
  const { client } = chooser(() => ({ answer: null, inputTokens: 12 }));
  assert.deepEqual(await client.decide("x", CHOICE), {
    id: "reaction",
    answer: null,
    probability: null,
    reasoned: false,
  });
});

test("a refused key or a vendor out of service stops the run, in the contract's words", async () => {
  const refused = chooser(() => new DecisionCallError("credentials", "no", { status: 401 }));
  await assert.rejects(
    refused.client.decideBatch([{ content: "x", questions: [YESNO] }]),
    (err) =>
      err instanceof ClosedQuestionError && err.reason === "credentials" && err.status === 401,
  );
  const busy = chooser(() => new DecisionCallError("rate_limited", "slow down", { status: 429 }));
  await assert.rejects(
    busy.client.decide("x", YESNO),
    (err) => err instanceof ClosedQuestionError && err.reason === "unavailable",
  );
});

test("the decision vendor answers when the deployment names one, and nothing does otherwise", () => {
  const none = decisionClosedQuestions({ config: () => resolveConfig({ env: {} }) });
  assert.equal(none.configured(), false);
  assert.equal(none.client({ feature: "outcome_questions" }), null);

  const server = decisionClosedQuestions({
    config: () =>
      resolveConfig({
        env: {
          DECISION_PROVIDER: "custom",
          DECISION_BASE_URL: "http://localhost:9999",
          DECISION_MODEL: "decision-model",
        },
      }),
  });
  assert.equal(server.configured(), true);
  assert.equal(server.client({ feature: "outcome_questions" })?.model, "decision-model");
});

test("an edition's own engine is asked while it is configured, else the decision vendor", () => {
  const fake = (configured: boolean, model: string): ClosedQuestionsPort => ({
    configured: () => configured,
    client: () =>
      configured ? { ...chooser(() => ({ answer: null, inputTokens: 0 })).client, model } : null,
  });
  const core = fake(true, "core-model");
  assert.equal(
    closedQuestionsPort(fake(true, "edition-model"), core).client()?.model,
    "edition-model",
  );
  assert.equal(
    closedQuestionsPort(fake(false, "edition-model"), core).client()?.model,
    "core-model",
  );
  assert.equal(closedQuestionsPort(undefined, core).client()?.model, "core-model");
  assert.equal(closedQuestionsPort(undefined, fake(false, "core-model")).configured(), false);
});
