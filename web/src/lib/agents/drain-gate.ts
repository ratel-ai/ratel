import { type Config, getConfig } from "@/config";
import { agentModelConfig } from "@/lib/agents/config";
import type { DrainStep } from "@/lib/contracts/registry";

/**
 * The agents' drain steps run only while the deployment has a model (ADR-0016). Otherwise each
 * step returns at once, before any database read, so a deployment without a model key pays
 * nothing for the agents.
 */

/** Whether the agents can run in this deployment, known with no database read. */
export function agentsCanRun(config: Pick<Config, "anthropic" | "models"> = getConfig()): boolean {
  return agentModelConfig(config) !== null;
}

/** The steps, each one idle while the agents cannot run. */
export function onlyWhenAgentsCanRun(
  steps: readonly DrainStep[],
  canRun: () => boolean = () => agentsCanRun(),
): DrainStep[] {
  return steps.map((step) => ({
    ...step,
    run: async () => (canRun() ? step.run() : {}),
  }));
}
