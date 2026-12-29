import type { ModelCallGate } from "@/lib/agents/runtime/run";
import type { AgentBudgetAnswer, AgentBudgetRequest } from "@/lib/contracts/entitlements";
import { checkAgentBudget } from "@/lib/platform/entitlements";
import { resetDay } from "./meter";

/**
 * The run's question before each model call (ADR-0016): the edition's agent budget. A refusal
 * becomes the message the thread shows; it says why in words, and names the cap that is full and
 * when it resets as data (`limit`).
 */
export function agentBudgetGate(
  check: (request: AgentBudgetRequest) => Promise<AgentBudgetAnswer> = checkAgentBudget,
): ModelCallGate {
  return async (request) => {
    const answer = await check(request);
    if (answer.allowed) return { allowed: true };
    const { cap, resetsAt, unchecked } = answer;
    // A budget that could not be read is not a budget that is used.
    return {
      allowed: false,
      message: limitMessage(answer),
      ...(unchecked ? {} : { limit: { cap, resetsAt } }),
    };
  };
}

/**
 * A refusal for a reader with no page, such as an agent over MCP: the edition's words, which say why
 * and what to do, and the day of the reset. The console says it in one line (`budgetUsedLine`).
 */
export function limitMessage(answer: Extract<AgentBudgetAnswer, { allowed: false }>): string {
  const reset = answer.resetsAt ? ` It resets on ${resetDay(answer.resetsAt)}.` : "";
  return `The agent stopped: ${answer.message}${reset}`.replace(/\s+/g, " ").trim();
}
