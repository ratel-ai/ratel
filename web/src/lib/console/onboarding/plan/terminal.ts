import { buildQuickstart, type QuickstartTarget } from "@/lib/console/onboarding/quickstart";

/** The characters of a connect code that a shell command may hold. */
const SAFE_CODE = /^[A-Za-z0-9-]{1,64}$/;

/**
 * What a person runs in their terminal. With a connect code, `ratel connect` saves the project's
 * key in the agent's folder. Without one (`agentConnect` is off, or the code was refused), the
 * exporter's variables for an agent that already sends OpenTelemetry traces.
 */
export function terminalCommand({
  ratelUrl,
  connectCode,
  ...target
}: QuickstartTarget & { ratelUrl: string; connectCode?: string }): string {
  return connectCode && SAFE_CODE.test(connectCode)
    ? `npx @ratel-ai/cli connect --code ${connectCode} --url ${ratelUrl.replace(/\/+$/, "")}`
    : buildQuickstart("otel", target).code;
}
