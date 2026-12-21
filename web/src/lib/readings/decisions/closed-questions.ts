import { type Config, getConfig } from "@/config";
import { composition } from "@/lib/composition/ports";
import {
  type ClosedQuestion,
  type ClosedQuestionAnswer,
  type ClosedQuestionClient,
  type ClosedQuestionClientOptions,
  ClosedQuestionError,
  type ClosedQuestionRequest,
  type ClosedQuestionResult,
  type ClosedQuestionsPort,
} from "@/lib/contracts/closed-questions";
import type { DecisionFraming, DecisionOption, DecisionResult } from "@/lib/contracts/models";
import { providersForProject } from "@/lib/platform/provider-routing";
import { choiceClient } from "./choice";
import { type ResolvedDecisionEngine, resolveDecisionEngine } from "./engine";
import { DecisionCallError, decisionClient } from "./openai";
import type { DecisionVendorName } from "./vendors";

/**
 * The core's question engine: closed questions put to the deployment's decision vendor
 * (`DECISION_PROVIDER`, ADR-0018 §9), the one that answers the match-quality judge, the workflow
 * decisions and the topics, under the feature `outcome_questions`. An edition's own engine
 * (`CompositionPorts.closedQuestions`) is asked first while it is configured; with neither, nothing
 * is asked and the reading stays rule-only.
 *
 * Each question is one closed-set choice about the content: a yes/no question chooses between
 * `yes` and `no`, a choice question between its options. A batch is its questions one after the
 * other, so it saves no round trip here; the answers and the tokens come back as the contract
 * says. A vendor's own failure to read one question leaves that answer empty and the rest
 * standing; a refused key or a vendor out of service stops the batch.
 */

/** What every question reads the content as. */
export const CLOSED_QUESTION_ABOUT =
  "An exchange between a person and an AI agent: what the person asked, what the agent did and what it replied.";

const YES_NO: readonly DecisionOption[] = [
  { id: "yes", does: "Yes" },
  { id: "no", does: "No" },
];

type Choose = (
  query: string,
  options: readonly DecisionOption[],
  framing: DecisionFraming,
) => Promise<DecisionResult>;

export interface DecisionQuestionsDeps {
  engine?: (config: Config) => ResolvedDecisionEngine | null;
  /**
   * The decision vendor of the organization the questions are about (`providersFor`, ADR-0034),
   * for the default engine; null for none. Absent, the one the settings name.
   */
  vendor?: DecisionVendorName | null;
  config?: () => Config;
  fetchImpl?: typeof fetch;
}

function optionsOf(question: ClosedQuestion): readonly DecisionOption[] {
  return question.kind === "yesno"
    ? YES_NO
    : question.options.map((option) => ({
        id: option.option,
        does: option.description || option.option,
      }));
}

function answerOf(question: ClosedQuestion, result: DecisionResult): ClosedQuestionAnswer {
  const answer = result.answer;
  if (!answer) return { id: question.id, answer: null, probability: null, reasoned: false };
  const probability =
    question.kind === "yesno"
      ? (answer.probabilities.yes ??
        (answer.choice === "yes" ? answer.confidence : 1 - answer.confidence))
      : (answer.probabilities[answer.choice] ?? answer.confidence);
  return { id: question.id, answer: answer.choice, probability, reasoned: false };
}

/** A failure that stops the batch, in the contract's words; null for one that leaves this question unanswered. */
function stopping(err: unknown): ClosedQuestionError | null {
  if (!(err instanceof DecisionCallError)) return null;
  const status = err.status ?? null;
  if (err.reason === "credentials")
    return new ClosedQuestionError("credentials", err.message, status, { cause: err });
  if (err.reason === "rate_limited" || err.reason === "unavailable")
    return new ClosedQuestionError("unavailable", err.message, status, { cause: err });
  return null;
}

/** A client over one decision vendor's choice call. */
export function closedQuestionsOver(choose: Choose, model: string): ClosedQuestionClient {
  async function ask(
    content: string,
    question: ClosedQuestion,
  ): Promise<{ answer: ClosedQuestionAnswer | null; inputTokens: number }> {
    try {
      const result = await choose(content, optionsOf(question), {
        about: CLOSED_QUESTION_ABOUT,
        question: question.instructions,
      });
      return { answer: answerOf(question, result), inputTokens: result.inputTokens };
    } catch (err) {
      const stop = stopping(err);
      if (stop) throw stop;
      return { answer: null, inputTokens: 0 };
    }
  }
  return {
    model,
    async decide(content, question) {
      const { answer } = await ask(content, question);
      return answer ?? { id: question.id, answer: null, probability: null, reasoned: false };
    },
    async decideBatch(requests: readonly ClosedQuestionRequest[]): Promise<ClosedQuestionResult> {
      const answers: (ClosedQuestionAnswer | null)[][] = [];
      let inputTokens = 0;
      for (const request of requests) {
        const row: (ClosedQuestionAnswer | null)[] = [];
        for (const question of request.questions) {
          const asked = await ask(request.content, question);
          inputTokens += asked.inputTokens;
          row.push(asked.answer);
        }
        answers.push(row);
      }
      return { answers, inputTokens, outputTokens: 0 };
    },
  };
}

/** The core's question engine over the deployment's decision vendor. */
export function decisionClosedQuestions(deps: DecisionQuestionsDeps = {}): ClosedQuestionsPort {
  const config = deps.config ?? (() => getConfig());
  const engine = deps.engine ?? ((current: Config) => resolveDecisionEngine(current, deps.vendor));
  return {
    configured: () => engine(config()) !== null,
    client(options: ClosedQuestionClientOptions = {}) {
      const resolved = engine(config());
      if (!resolved) return null;
      const feature = options.feature;
      if (resolved.name === "openai") {
        const client = decisionClient({
          apiKey: resolved.apiKey,
          baseUrl: resolved.baseUrl,
          ...(resolved.model ? { model: resolved.model } : {}),
          retryRateLimit: true,
          ...(feature ? { feature } : {}),
          ...(deps.fetchImpl ? { fetchImpl: deps.fetchImpl } : {}),
        });
        return closedQuestionsOver(client.decideChoice, client.model);
      }
      const client = choiceClient({
        vendor: resolved.name,
        baseUrl: resolved.baseUrl,
        model: resolved.model ?? "",
        ...(resolved.apiKey ? { apiKey: resolved.apiKey } : {}),
        retryRateLimit: true,
        ...(feature ? { feature } : {}),
        ...(deps.fetchImpl ? { fetchImpl: deps.fetchImpl } : {}),
      });
      return closedQuestionsOver(client.decideChoice, client.model);
    },
  };
}

/**
 * The engine a project's questions go to: the edition's own while it is configured, else the
 * decision vendor of the project's organization (`providersForProject`, ADR-0034).
 */
export async function projectClosedQuestions(
  projectId: string,
  edition: ClosedQuestionsPort | undefined = composition.closedQuestions,
): Promise<ClosedQuestionsPort> {
  const { decisions } = await providersForProject(projectId);
  return closedQuestionsPort(edition, decisionClosedQuestions({ vendor: decisions }));
}

/**
 * The engine the outcome reading asks: the edition's own while it is configured, else the
 * deployment's decision vendor. Decided at each use, so a key set later counts.
 */
export function closedQuestionsPort(
  edition: ClosedQuestionsPort | undefined,
  core: ClosedQuestionsPort = decisionClosedQuestions(),
): ClosedQuestionsPort {
  const pick = () => (edition?.configured() ? edition : core);
  return {
    configured: () => pick().configured(),
    client: (options) => pick().client(options),
  };
}
