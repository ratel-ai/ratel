import { createAmazonBedrock } from "@ai-sdk/amazon-bedrock";
import { createAnthropic } from "@ai-sdk/anthropic";
import { fromNodeProviderChain } from "@aws-sdk/credential-providers";
import { generateText, isStepCount, type LanguageModel, type ModelMessage, type ToolSet } from "ai";
import type { AgentModelConfig } from "@/lib/agents/config";
import { euBedrockProfile } from "@/lib/readings/anthropic/client";

/**
 * The model seam of an agent run: one step (one model call, with the tool calls it makes run), and
 * the steer-or-queue decision for a message that arrives while the run works. The run loop sees
 * only this, so a test drives it with a fake model.
 */

export type StepUsage = { inputTokens: number; outputTokens: number; cachedTokens: number };

export type StepToolCall = {
  toolCallId: string;
  toolName: string;
  input: unknown;
  /** What the tool answered; undefined when it threw. */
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
/** The output cap of a steer-or-queue decision: one word. */
export const DECIDE_MAX_OUTPUT_TOKENS = 16;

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

/** The Bedrock Region; from here the `eu.` profiles stay in EU member states, as for the Claude client. */
const BEDROCK_REGION = "eu-central-1";

const DECIDE_SYSTEM = [
  "You route a chat message that arrived while an assistant works on a request.",
  "Answer `steer` when the new message changes, corrects, narrows or cancels the work in progress.",
  "Answer `queue` when it is a separate request that can wait until the current answer is done.",
  "Answer with the one word only.",
].join("\n");

/** The AI SDK model for a configured provider. */
export function languageModelFor(config: AgentModelConfig, modelId: string): LanguageModel {
  if (config.provider === "bedrock") {
    const bedrock = createAmazonBedrock({
      region: BEDROCK_REGION,
      credentialProvider: fromNodeProviderChain(),
    });
    return bedrock(euBedrockProfile(modelId));
  }
  return createAnthropic({ apiKey: config.apiKey })(modelId);
}

/** The model seam over the Vercel AI SDK. */
export function aiSdkAgentModel(
  config: AgentModelConfig,
  modelFor: (config: AgentModelConfig, modelId: string) => LanguageModel = languageModelFor,
): AgentModel {
  return {
    async step({ model, system, messages, tools, maxOutputTokens }) {
      const result = await generateText({
        model: modelFor(config, model),
        system,
        messages,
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
      return {
        text: result.text,
        toolCalls: result.toolCalls.map((call) => ({
          toolCallId: call.toolCallId,
          toolName: call.toolName,
          input: call.input,
          output: outputs.get(call.toolCallId),
          ...(failed.has(call.toolCallId) ? { error: true } : {}),
        })),
        responseMessages: result.response.messages,
        finished: result.toolCalls.length === 0,
        usage: usageOf(result.usage),
      };
    },

    async decide({ model, work, message, maxOutputTokens }) {
      const result = await generateText({
        model: modelFor(config, model),
        system: DECIDE_SYSTEM,
        maxOutputTokens,
        prompt: `Work in progress:\n${work}\n\nNew message:\n${message}`,
      });
      return {
        decision: /\bsteer\b/i.test(result.text) ? "steer" : "queue",
        usage: usageOf(result.usage),
      };
    },
  };
}

function usageOf(usage: {
  inputTokens: number | undefined;
  outputTokens: number | undefined;
  inputTokenDetails?: { cacheReadTokens: number | undefined };
}): StepUsage {
  return {
    inputTokens: usage.inputTokens ?? 0,
    outputTokens: usage.outputTokens ?? 0,
    cachedTokens: usage.inputTokenDetails?.cacheReadTokens ?? 0,
  };
}
