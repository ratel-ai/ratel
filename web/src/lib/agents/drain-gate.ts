import { type Config, getConfig } from "@/config";
import { agentModelConfig } from "@/lib/agents/config";
import type { DrainStep } from "@/lib/contracts/registry";
import { type FeatureFlagDeps, featureOffForAll } from "@/lib/platform/experimental-features";

/**
 * The agents' drain steps run only while the agents can run somewhere (ADR-0014): the `agents`
 * flag is not off for every project, and the deployment has a model. Otherwise each step returns
 * at once, before any database read, so a deployment without the agents pays nothing for them.
 */

/** Whether the agents can run in this deployment, known with no database read. */
export function agentsCanRun(
  deps: Partial<Omit<FeatureFlagDeps, "config">> & {
    config?: Pick<Config, "flags" | "experimentalFeatures" | "anthropic" | "models">;
  } = {},
): boolean {
  const config = deps.config ?? getConfig();
  if (featureOffForAll("agents", { ...deps, config })) return false;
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
