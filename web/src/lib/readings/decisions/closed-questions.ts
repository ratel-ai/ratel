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
import { type ProviderRoutingDeps, providersForProject } from "@/lib/platform/provider-routing";
import { engineClient } from "./client";
import {
  preferredDecisionEngine,
  type ResolvedDecisionEngine,
  resolveDecisionEngine,
} from "./engine";
import { DecisionCallError } from "./openai";
import type { DecisionVendorName } from "./vendors";

/**
 * The core's question engine: closed questions put to the deployment's decision vendor
 * (`DECISION_PROVIDER`, ADR-0018 §9), the one that answers the match-quality judge, the workflow
 * decisions and the topics, under the feature `outcome_questions`. An edition's own engine
 * (`CompositionPorts.closedQuestions`) is asked in its place while it is configured, for the
 * organizations whose decision vendor is the engine's own; with neither, nothing is asked and the
 * reading stays rule-only.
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
      const client = engineClient(resolved, {
        retryRateLimit: true,
        feature: options.feature,
        fetchImpl: deps.fetchImpl,
      });
      return closedQuestionsOver(client.decideChoice, client.model);
    },
  };
}

/**
 * The engine the questions of an organization go to, by its decision vendor (`providersFor`,
 * ADR-0034; null for none, undefined for the one the settings name): the edition's own when it is
 * that vendor's, else the core's over it.
 */
export function vendorClosedQuestions(
  vendor: DecisionVendorName | null | undefined,
  edition: ClosedQuestionsPort | undefined = composition.closedQuestions,
): ClosedQuestionsPort {
  return closedQuestionsPort(edition, decisionClosedQuestions({ vendor }), vendor);
}

/** The engine a project's questions go to: that of its organization (`vendorClosedQuestions`). */
export async function projectClosedQuestions(
  projectId: string,
  edition: ClosedQuestionsPort | undefined = composition.closedQuestions,
  routing: ProviderRoutingDeps = {},
): Promise<ClosedQuestionsPort> {
  const { decisions } = await providersForProject(projectId, routing);
  return vendorClosedQuestions(decisions, edition);
}

/**
 * The engine closed questions go to: the edition's own while it is configured and sends content to
 * `vendor` (an engine that names no vendor serves every organization), else the core's. `vendor` is
 * the organization's decision vendor (null for none); undefined, the one the settings name. Decided
 * at each use, so a key set later counts.
 */
export function closedQuestionsPort(
  edition: ClosedQuestionsPort | undefined,
  core: ClosedQuestionsPort = decisionClosedQuestions(),
  vendor?: DecisionVendorName | null,
  config: () => Config = getConfig,
): ClosedQuestionsPort {
  const serves = (engine: ClosedQuestionsPort) =>
    engine.vendor === undefined ||
    engine.vendor === (vendor === undefined ? preferredDecisionEngine(config()) : vendor);
  const pick = () => (edition?.configured() && serves(edition) ? edition : core);
  return {
    configured: () => pick().configured(),
    client: (options) => pick().client(options),
  };
}
