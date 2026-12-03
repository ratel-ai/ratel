import { reply } from "@/lib/console/scope/member-access";
import { sandboxHref } from "@/lib/views/sandboxes";
import type { StartExperimentResult } from "./experiments";

/**
 * A refused start that waits for a person to set secrets (`missing_secrets`, or `not_ready` when
 * the newest version failed with unset secrets): their names and the link to the Secrets section
 * of the sandbox, also at the end of the message, which is what the CLI prints. Never a value.
 * Null for any other refusal. The key routes of runs and experiments share it.
 */
export function secretsRefusal(
  status: number,
  result: Extract<StartExperimentResult, { ok: false }>,
  projectId: string,
  publicUrl: (path: string) => string,
): Response | null {
  const { sandbox, secrets } = result;
  if (!sandbox || !secrets?.length) return null;
  const consoleUrl = publicUrl(sandboxHref(projectId, sandbox, "secrets"));
  return reply(status, {
    error: result.reason,
    message: `${result.message} Secrets: ${consoleUrl}`,
    consoleUrl,
    sandbox,
    secrets,
  });
}
