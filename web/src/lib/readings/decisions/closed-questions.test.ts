import assert from "node:assert/strict";
import { test } from "node:test";
import { resolveConfig } from "@/config";
import {
  type ClosedQuestion,
  ClosedQuestionError,
  type ClosedQuestionsPort,
} from "@/lib/contracts/closed-questions";
import type { DecisionFraming, DecisionOption, DecisionResult } from "@/lib/contracts/models";
import type { DecisionVendorName } from "@/lib/contracts/provider-routing";
import {
  CLOSED_QUESTION_ABOUT,
  closedQuestionsOver,
  closedQuestionsPort,
  decisionClosedQuestions,
  projectClosedQuestions,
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

/** A question engine that names its model, and the vendor it sends content to when it has one. */
function engine(
  model: string,
  { configured = true, vendor }: { configured?: boolean; vendor?: DecisionVendorName } = {},
): ClosedQuestionsPort {
  return {
    ...(vendor ? { vendor } : {}),
    configured: () => configured,
    client: () =>
      configured ? { ...chooser(() => ({ answer: null, inputTokens: 0 })).client, model } : null,
  };
}

test("an edition's engine that names no vendor is asked while it is configured, else the decision vendor", () => {
  const core = engine("core-model");
  const edition = engine("edition-model");
  assert.equal(closedQuestionsPort(edition, core).client()?.model, "edition-model");
  assert.equal(closedQuestionsPort(edition, core, "openai").client()?.model, "edition-model");
  assert.equal(
    closedQuestionsPort(engine("edition-model", { configured: false }), core).client()?.model,
    "core-model",
  );
  assert.equal(closedQuestionsPort(undefined, core).client()?.model, "core-model");
  assert.equal(
    closedQuestionsPort(undefined, engine("core-model", { configured: false })).configured(),
    false,
  );
});

test("an edition's engine that names its vendor answers only for an organization with that vendor", () => {
  const core = engine("core-model");
  const edition = engine("edition-model", { vendor: "levanto" });
  assert.equal(closedQuestionsPort(edition, core, "levanto").client()?.model, "edition-model");
  assert.equal(closedQuestionsPort(edition, core, "openai").client()?.model, "core-model");
  const keyless = engine("edition-model", { vendor: "levanto", configured: false });
  assert.equal(closedQuestionsPort(keyless, core, "levanto").client()?.model, "core-model");
});

test("an organization with no decision vendor is asked nothing, whatever the edition's engine", () => {
  const port = closedQuestionsPort(
    engine("edition-model", { vendor: "levanto" }),
    decisionClosedQuestions({ vendor: null }),
    null,
  );
  assert.equal(port.configured(), false);
  assert.equal(port.client({ feature: "outcome_questions" }), null);
});

test("with no organization's vendor, the one the settings name decides", () => {
  const core = engine("core-model");
  const edition = engine("edition-model", { vendor: "levanto" });
  const pick = (env: Record<string, string>) =>
    closedQuestionsPort(edition, core, undefined, () => resolveConfig({ env })).client()?.model;
  assert.equal(pick({}), "core-model");
  assert.equal(pick({ DECISION_PROVIDER: "levanto" }), "edition-model");
});

test("a project's questions go to the edition's engine only when its organization has that vendor", async () => {
  const edition = engine("edition-model", { vendor: "levanto" });
  const asked: string[] = [];
  const portFor = (decisions: DecisionVendorName | null) =>
    projectClosedQuestions("project-1", edition, {
      organizationOf: async (projectId) => `organization of ${projectId}`,
      port: {
        forOrganization: async (organizationId) => {
          asked.push(organizationId);
          return { decisions, claude: null };
        },
      },
    });
  assert.equal((await portFor("levanto")).client()?.model, "edition-model");
  assert.notEqual((await portFor("openai")).client()?.model, "edition-model");
  assert.equal((await portFor(null)).configured(), false);
  assert.deepEqual(asked, Array(3).fill("organization of project-1"));
});
