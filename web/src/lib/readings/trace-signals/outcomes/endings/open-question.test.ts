import assert from "node:assert/strict";
import { test } from "node:test";
import type { OutcomeAsk, OutcomeVerdict } from "@/lib/readings/trace-signals/outcomes/ask";
import {
  lastSentence,
  OPEN_QUESTION,
  openQuestionAskKey,
  openQuestionByRule,
  openQuestionOf,
} from "@/lib/readings/trace-signals/outcomes/endings/open-question";
import type {
  EndingContext,
  EndingTurn,
  EndingWords,
} from "@/lib/readings/trace-signals/outcomes/endings/types";
import { unansweredQuestion } from "@/lib/readings/trace-signals/outcomes/endings/unanswered-question";
import type { RunEndings } from "@/lib/readings/trace-signals/outcomes/run-queries";
import { taskOutcome } from "@/lib/readings/trace-signals/outcomes/tasks";

/**
 * The unanswered-question reading: the rules on the agent's last reply, in
 * each language they cover, then the reader over a session's last run.
 */

const cases: Array<
  [language: string, reply: string, expected: "question" | "not_question" | null]
> = [
  // English
  ["en", "I found two accounts named Acme. Which one do you mean?", "question"],
  ["en", "I can cancel it. Please confirm the order number.", "question"],
  ["en", "Could you share the invoice ID?", "question"],
  ["en", "Should I delete all three files?", "question"],
  [
    "en",
    "Done, the report is in your inbox. Is there anything else I can help with?",
    "not_question",
  ],
  [
    "en",
    "Why did it fail? The token had expired, so I renewed it and the sync ran.",
    "not_question",
  ],
  ["en", "The refund was issued.", "not_question"],
  ["en", "Here it is. Do you want it as a PDF too?", null],
  // Turkish
  ["tr", "İki hesap buldum. Hangi hesabı kastediyorsunuz?", "question"],
  ["tr", "Siparişi iptal edebilirim. Lütfen sipariş numaranızı paylaşın.", "question"],
  ["tr", "Fatura numarasını paylaşabilir misiniz?", "question"],
  ["tr", "Ödemeniz alındı. Yardımcı olabileceğim başka bir konu var mı?", "not_question"],
  ["tr", "İade işlemi tamamlandı.", "not_question"],
  // Spanish
  ["es", "Encontré dos cuentas. ¿Cuál quieres usar?", "question"],
  ["es", "Puedo cancelarlo. Por favor, confirma el número de pedido.", "question"],
  ["es", "¿Podrías indicarme la fecha de la reserva?", "question"],
  ["es", "Listo, ya está enviado. ¿Hay algo más en lo que pueda ayudarte?", "not_question"],
  ["es", "El reembolso se ha emitido.", "not_question"],
  // German
  ["de", "Ich habe zwei Konten gefunden. Welches meinen Sie?", "question"],
  ["de", "Ich kann es stornieren. Bitte bestätigen Sie die Bestellnummer.", "question"],
  ["de", "Könnten Sie mir bitte die Rechnungsnummer nennen?", "question"],
  ["de", "Erledigt. Kann ich Ihnen noch bei etwas helfen?", "not_question"],
  ["de", "Die Erstattung wurde veranlasst.", "not_question"],
];

for (const [language, reply, expected] of cases)
  test(`rule (${language}): ${JSON.stringify(reply)} reads as ${expected}`, () => {
    assert.equal(openQuestionByRule(reply), expected);
  });

test("an empty or missing reply is no question", () => {
  assert.equal(openQuestionByRule(""), "not_question");
  assert.equal(openQuestionByRule(null), "not_question");
});

test("the last sentence is what the person was left with, the Spanish ¿ opening its own", () => {
  assert.equal(lastSentence("Done.  Which one?\n"), "Which one?");
  assert.equal(lastSentence("Listo ¿Cuál prefieres?"), "¿Cuál prefieres?");
});

test("the model's yes counts only when sure", () => {
  assert.equal(openQuestionOf({ answer: "yes", probability: 0.9 }), true);
  assert.equal(openQuestionOf({ answer: "yes", probability: null }), true);
  assert.equal(openQuestionOf({ answer: "yes", probability: 0.6 }), false);
  assert.equal(openQuestionOf({ answer: "no", probability: 0.95 }), false);
  assert.equal(openQuestionOf(undefined), false);
});

const turn = (turnId: string, runId: string | null = `run-${turnId}`): EndingTurn => ({
  turnId,
  sessionId: `s-${turnId}`,
  runId,
});

function context(
  replies: Record<string, string>,
  quiet: string[],
  opts: { ask?: EndingWords["ask"]; failed?: string[] } = {},
): EndingContext & { seen: { quiet: string[][]; asks: OutcomeAsk[] } } {
  const seen = { quiet: [] as string[][], asks: [] as OutcomeAsk[] };
  const runs = new Map<string, RunEndings>(
    (opts.failed ?? []).map((runId) => [runId, { calls: [], failed: true }]),
  );
  return {
    projectId: "p-1",
    runs,
    endingsRead: "finish_reason",
    seen,
    words: {
      quietLastTurns: async (ids) => {
        seen.quiet.push([...ids]);
        return new Set(ids.filter((id) => quiet.includes(id)));
      },
      replies: async (runIds) =>
        new Map(runIds.flatMap((id) => (replies[id] ? [[id, replies[id]] as const] : []))),
      ...(opts.ask
        ? {
            ask: async (asks) => {
              seen.asks.push(...asks);
              return opts.ask?.(asks) ?? new Map();
            },
          }
        : {}),
    },
  };
}

test("a quiet session's last run that ends on a clarifying question is unanswered_question", async () => {
  const ctx = context({ "run-a": "Which account do you mean?", "run-b": "Done, it is saved." }, [
    "a",
    "b",
  ]);
  const read = await unansweredQuestion.read([turn("a"), turn("b")], ctx);
  assert.deepEqual([...read], [["a", "unanswered_question"]]);
});

test("a run whose session is not yet quiet, or not its last, is not read", async () => {
  const ctx = context({ "run-a": "Which account do you mean?" }, []);
  const read = await unansweredQuestion.read([turn("a")], ctx);
  assert.equal(read.size, 0);
  assert.deepEqual(ctx.seen.quiet, [["a"]]);
});

test("a turn with no run, or a run that failed, is left to the other readers", async () => {
  const ctx = context({ "run-b": "Which one?" }, ["a", "b"], { failed: ["run-b"] });
  const read = await unansweredQuestion.read([turn("a", null), turn("b")], ctx);
  assert.equal(read.size, 0);
});

test("without the word loaders nothing is read", async () => {
  const read = await unansweredQuestion.read([turn("a")], {
    projectId: "p-1",
    runs: new Map(),
    endingsRead: "finish_reason",
  });
  assert.equal(read.size, 0);
});

test("a question the rules leave open goes to the model, and only a sure yes counts", async () => {
  const verdicts: Record<string, OutcomeVerdict> = {
    [openQuestionAskKey("a")]: { answer: "yes", probability: 0.93 },
    [openQuestionAskKey("b")]: { answer: "yes", probability: 0.5 },
  };
  const ctx = context(
    {
      "run-a": "Do you want the March or the April invoice?",
      "run-b": "Do you want it as a PDF too?",
      "run-c": "Which one do you mean?",
    },
    ["a", "b", "c"],
    { ask: async () => new Map(Object.entries(verdicts)) },
  );
  const read = await unansweredQuestion.read([turn("a"), turn("b"), turn("c")], ctx);
  assert.deepEqual([...read].sort(), [
    ["a", "unanswered_question"],
    ["c", "unanswered_question"],
  ]);
  // The rule decided c: only the open ones were asked, with the reply as content.
  assert.deepEqual(
    ctx.seen.asks.map((ask) => [ask.key, ask.question.id]),
    [
      [openQuestionAskKey("a"), OPEN_QUESTION.id],
      [openQuestionAskKey("b"), OPEN_QUESTION.id],
    ],
  );
  assert.match(ctx.seen.asks[0]?.content ?? "", /March or the April/);
});

test("with the model layer off, a question the rules leave open is not read", async () => {
  const ctx = context({ "run-a": "Do you want it as a PDF too?" }, ["a"]);
  const read = await unansweredQuestion.read([turn("a")], ctx);
  assert.equal(read.size, 0);
});

test("a task that ends on an unanswered question is not completed, for that reason, though its calls worked", () => {
  const outcome = taskOutcome(
    { goalSource: "request" },
    [
      {
        turnId: "t-1",
        startedAt: new Date(0),
        endedAt: new Date(1),
        okCalls: 2,
        failedCalls: 0,
        streaks: 0,
        unmetSearches: 0,
        result: "failed",
        resultSource: "rule",
        cause: "unanswered_question",
      },
    ],
    null,
  );
  assert.deepEqual(
    [outcome.result, outcome.reason, outcome.cause],
    ["not_completed", "unanswered_question", "unanswered_question"],
  );
});
