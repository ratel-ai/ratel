import { createAmazonBedrock } from "@ai-sdk/amazon-bedrock";
import { createAnthropic } from "@ai-sdk/anthropic";
import { fromNodeProviderChain } from "@aws-sdk/credential-providers";
import {
  generateText,
  isStepCount,
  type LanguageModel,
  type ModelMessage,
  type SystemModelMessage,
  type ToolSet,
} from "ai";
import type { AgentModelConfig } from "@/lib/agents/config";
import { bedrockRegionOf } from "@/lib/contracts/claude-bedrock";
import { getLogger, type LogWarn } from "@/lib/platform/logger";
import { bedrockProfileIn } from "@/lib/readings/anthropic/client";

/**
 * The model seam of an agent run: one step (one model call, with the tool calls it makes run), and
 * the steer-or-queue decision for a message that arrives while the run works. The run loop sees
 * only this, so a test drives it with a fake model.
 */

export type StepUsage = {
  /** Every prompt token: the fresh ones, those read from the cache and those written to it. */
  inputTokens: number;
  outputTokens: number;
  /** Prompt tokens read from the cache (a part of the input). */
  cachedTokens: number;
  /** Prompt tokens written to the cache (a part of the input); absent for none. */
  cacheWriteTokens?: number;
};

export type StepToolCall = {
  toolCallId: string;
  toolName: string;
  input: unknown;
  /** What the tool answered; undefined when it threw, `{ isError, message }` when it did not run. */
  output: unknown;
  error?: boolean;
};

export type StepResult = {
  text: string;
  toolCalls: StepToolCall[];
  /** The step's messages, to append to the conversation. */
  responseMessages: ModelMessage[];
  /** The model answered without asking for a tool: the turn is over. */
  finished: boolean;
  usage: StepUsage;
};

export type SteerDecision = "steer" | "queue";

/** The output cap of one step: with the input, the most a step can cost (the run reserves it). */
export const STEP_MAX_OUTPUT_TOKENS = 4096;
/**
 * The output cap of a steer-or-queue decision. The answer is one word, but thinking counts as
 * output, and some models that `AGENTS_CHEAP_MODEL` can name always think (`THINKING_OFF`).
 */
export const DECIDE_MAX_OUTPUT_TOKENS = 1024;

/**
 * The models that decide with thinking `disabled`: all but Haiku 4.5 think by default. Others get
 * no setting. Sonnet 5.5 and later, Opus 5.5 and later, and Fable answer `disabled` with a 400,
 * and the AI SDK does not know that of each one. The 4.x models think only when asked.
 */
const THINKING_OFF = /^claude-(?:haiku-4-5|haiku-5-5|sonnet-5|opus-5)(?:-\d{8})?$/;

/** What the model and the thread read for a tool call that did not run. */
export const NOT_RUN_TEXT = "Not run: the answer was cut off. Ask for fewer tools at once.";

export interface AgentModel {
  step(input: {
    model: string;
    system: string;
    messages: ModelMessage[];
    tools: ToolSet;
    maxOutputTokens: number;
  }): Promise<StepResult>;
  /** Whether a new message changes the work in progress (steer) or waits for its end (queue). */
  decide(input: {
    model: string;
    work: string;
    message: string;
    maxOutputTokens: number;
  }): Promise<{ decision: SteerDecision; usage: StepUsage }>;
}

/** Ends a cached prefix. Each provider reads its own key and ignores the other. */
const CACHE_MARKER = {
  anthropic: { cacheControl: { type: "ephemeral" } },
  bedrock: { cachePoint: { type: "default" } },
} satisfies ModelMessage["providerOptions"];

const DECIDE_SYSTEM = [
  "You route a chat message that arrived while an assistant works on a request.",
  "Answer `steer` when the new message changes, corrects, narrows or cancels the work in progress.",
  "Answer `queue` when it is a separate request that can wait until the current answer is done.",
  "Answer with the one word only.",
].join("\n");

/** The AI SDK model for a configured provider. */
export function languageModelFor(config: AgentModelConfig, modelId: string): LanguageModel {
  if (config.provider === "bedrock") {
    const target = bedrockTarget(config, modelId);
    const bedrock = createAmazonBedrock({
      region: target.region,
      credentialProvider: fromNodeProviderChain(),
    });
    return bedrock(target.modelId);
  }
  return createAnthropic({ apiKey: config.apiKey })(modelId);
}

/**
 * Where a Bedrock run calls a model: the Region of its geography (the same Regions as the Claude
 * client, `contracts/claude-bedrock.ts`) and the model's profile there. EU when none is named.
 */
export function bedrockTarget(
  config: AgentModelConfig,
  modelId: string,
): { region: string; modelId: string } {
  const area = config.area ?? "eu";
  return { region: bedrockRegionOf(area), modelId: bedrockProfileIn(modelId, area) };
}

const log = getLogger("agents.model");

/** The model seam over the Vercel AI SDK. */
export function aiSdkAgentModel(
  config: AgentModelConfig,
  modelFor: (config: AgentModelConfig, modelId: string) => LanguageModel = languageModelFor,
  warn: LogWarn = (message, fields) => log.warn(fields, message),
): AgentModel {
  return {
    async step({ model, system, messages, tools, maxOutputTokens }) {
      const result = await generateText({
        model: modelFor(config, model),
        ...cachedPrompt(system, messages, tools),
        tools,
        maxOutputTokens,
        stopWhen: isStepCount(1),
      });
      const outputs = new Map(
        result.toolResults.map((toolResult) => [toolResult.toolCallId, toolResult.output]),
      );
      const failed = new Set(
        result.content.flatMap((part) => (part.type === "tool-error" ? [part.toolCallId] : [])),
      );
      const { notRun, messages: responseMessages } = answerCallsNotRun(result.response.messages);
      return {
        text: result.text,
        toolCalls: result.toolCalls.map((call) => ({
          toolCallId: call.toolCallId,
          toolName: call.toolName,
          input: call.input,
          output: notRun.has(call.toolCallId)
            ? { isError: true, message: NOT_RUN_TEXT }
            : outputs.get(call.toolCallId),
          ...(failed.has(call.toolCallId) || notRun.has(call.toolCallId) ? { error: true } : {}),
        })),
        responseMessages,
        finished: result.toolCalls.length === 0,
        usage: usageOf(result.usage),
      };
    },

    async decide({ model, work, message, maxOutputTokens }) {
      const result = await generateText({
        model: modelFor(config, model),
        system: DECIDE_SYSTEM,
        maxOutputTokens,
        ...(THINKING_OFF.test(model) ? { reasoning: "none" as const } : {}),
        prompt: `Work in progress:\n${work}\n\nNew message:\n${message}`,
      });
      const usage = usageOf(result.usage);
      const word = result.finishReason === "stop" ? decisionIn(result.text) : null;
      if (!word) {
        // Never the texts: the member wrote one, and the answer can repeat it.
        warn("agent run: no steer-or-queue decision, the message is queued", {
          model,
          stop_reason: result.rawFinishReason ?? result.finishReason,
          output_tokens: usage.outputTokens,
          max_output_tokens: maxOutputTokens,
        });
      }
      return { decision: word ?? "queue", usage };
    },
  };
}

/** The decision that an answer names first (an explanation after it can name both), or null. */
function decisionIn(text: string): SteerDecision | null {
  const word = /\b(?:steer|queue)\b/i.exec(text)?.[0].toLowerCase();
  return word === "steer" || word === "queue" ? word : null;
}

/**
 * The prompt with its cache markers: Claude caches the tools, the system prompt and the messages up
 * to each one. Three of the four that a request may have:
 * - the system prompt, which another run with the same memory may read;
 * - the message before the last answer, where the step before this one ended. Claude looks back
 *   only about 20 blocks from a marker, and one step with many tool calls adds more than that;
 * - the last message, for the next step to read.
 *
 * A call with no tools is a whole turn (a triage). No step reads its prompt again, so it does not
 * pay for a cache write.
 */
function cachedPrompt(
  system: string,
  messages: readonly ModelMessage[],
  tools: ToolSet,
): { system: string | SystemModelMessage; messages: ModelMessage[] } {
  if (Object.keys(tools).length === 0) return { system, messages: [...messages] };
  const lastAnswer = messages.findLastIndex((message) => message.role === "assistant");
  const marked = new Set([lastAnswer - 1, messages.length - 1]);
  return {
    system: { role: "system", content: system, providerOptions: CACHE_MARKER },
    messages: messages.map((message, index) =>
      marked.has(index)
        ? { ...message, providerOptions: { ...message.providerOptions, ...CACHE_MARKER } }
        : message,
    ),
  };
}

/**
 * The step's messages, with an error result for each tool call that has none. The SDK runs no tool
 * of an answer that the output cap or a content filter cut off, and it refuses a conversation with
 * an open call: without a result, the next step throws `MissingToolResultsError`.
 */
function answerCallsNotRun(messages: readonly ModelMessage[]): {
  notRun: ReadonlySet<string>;
  messages: ModelMessage[];
} {
  const answered = new Set(
    messages.flatMap((message) =>
      message.role === "tool"
        ? message.content.flatMap((part) => (part.type === "tool-result" ? [part.toolCallId] : []))
        : [],
    ),
  );
  const open = messages.flatMap((message) =>
    message.role === "assistant" && typeof message.content !== "string"
      ? message.content.flatMap((part) =>
          part.type === "tool-call" && !part.providerExecuted && !answered.has(part.toolCallId)
            ? [part]
            : [],
        )
      : [],
  );
  if (open.length === 0) return { notRun: new Set(), messages: [...messages] };
  // The SDK joins tool messages that follow each other, so these can stand in one of their own.
  const results: ModelMessage = {
    role: "tool",
    content: open.map(({ toolCallId, toolName }) => ({
      type: "tool-result",
      toolCallId,
      toolName,
      output: { type: "error-text", value: NOT_RUN_TEXT },
    })),
  };
  return {
    notRun: new Set(open.map((call) => call.toolCallId)),
    messages: [...messages, results],
  };
}

function usageOf(usage: {
  inputTokens: number | undefined;
  outputTokens: number | undefined;
  inputTokenDetails?: {
    cacheReadTokens: number | undefined;
    cacheWriteTokens: number | undefined;
  };
}): StepUsage {
  return {
    inputTokens: usage.inputTokens ?? 0,
    outputTokens: usage.outputTokens ?? 0,
    cachedTokens: usage.inputTokenDetails?.cacheReadTokens ?? 0,
    cacheWriteTokens: usage.inputTokenDetails?.cacheWriteTokens ?? 0,
  };
}
