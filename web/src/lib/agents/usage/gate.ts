import type { ModelCallGate } from "@/lib/agents/runtime/run";
import type { AgentBudgetAnswer, AgentBudgetRequest } from "@/lib/contracts/entitlements";
import { checkAgentBudget } from "@/lib/platform/entitlements";

/**
 * The run's question before each model call (ADR-0016): the edition's agent budget. A refusal
 * becomes the message the thread shows; it names the cap that is full and when it resets, in words
 * and as data (`limit`).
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

/** A refusal in words: which cap, what to do, and when it resets. */
export function limitMessage(answer: Extract<AgentBudgetAnswer, { allowed: false }>): string {
  const reset = answer.resetsAt ? ` It resets ${new Date(answer.resetsAt).toUTCString()}.` : "";
  const who =
    answer.cap === "user"
      ? "You reached your agent budget across your organizations. Upgrade any one of them to continue."
      : "This organization reached its agent budget. Upgrade its plan to continue.";
  return `The agent stopped: ${answer.message} ${who}${reset}`.replace(/\s+/g, " ").trim();
}
