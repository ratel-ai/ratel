import type { ToolSet } from "ai";
import type { AgentModel, StepResult, StepToolCall } from "@/lib/agents/runtime/model";
import { INVESTIGATE } from "@/lib/agents/runtime/run";

/**
 * A model with no network that does a case as its script says, one tool call in each step, with the
 * real read tools. It checks the harness: its answer is made only from what the tools returned.
 */

export type ScriptedCall = { tool: string; input: Record<string, unknown> };

export type Script = {
  /** The reads. */
  calls: ScriptedCall[];
  /** The writes, from what the reads returned. */
  write?(outputs: unknown[]): ScriptedCall[];
  /** The answer, from what the reads returned; the outputs as JSON by default. */
  answer?(outputs: unknown[]): string;
};

/** Counted for each step, so a scripted run has a cost as a real one does. */
const USAGE = { inputTokens: 1_000, outputTokens: 100, cachedTokens: 0 };

export function scriptedModel({ calls, write, answer = asJson }: Script): AgentModel {
  const outputs: unknown[] = [];
  let writes: ScriptedCall[] | undefined;
  let step = 0;
  return {
    async step({ tools }) {
      // The triage of a system routine: the one call with no tools.
      if (Object.keys(tools).length === 0) return ending(`${INVESTIGATE}: the first candidate.`);
      if (step === calls.length) writes = write?.(outputs) ?? [];
      const next = calls[step] ?? writes?.[step - calls.length];
      step += 1;
      if (!next) {
        return ending(answer(outputs));
      }
      const call = await runCall(next, tools, step);
      if (!writes) outputs.push(call.output);
      return { text: "", toolCalls: [call], responseMessages: [], finished: false, usage: USAGE };
    },
    decide: async () => ({ decision: "queue", usage: USAGE }),
  };
}

function ending(text: string): StepResult {
  return {
    text,
    toolCalls: [],
    responseMessages: [{ role: "assistant", content: text }],
    finished: true,
    usage: USAGE,
  };
}

async function runCall(
  { tool, input }: ScriptedCall,
  tools: ToolSet,
  step: number,
): Promise<StepToolCall> {
  const execute = tools[tool]?.execute;
  if (!execute) throw new Error(`The run has no tool ${tool}.`);
  const toolCallId = `scripted-${step}`;
  const output = await execute(input as never, { toolCallId, messages: [] } as never);
  return { toolCallId, toolName: tool, input, output };
}

function asJson(outputs: unknown[]): string {
  return outputs.map((output) => JSON.stringify(output)).join("\n");
}
