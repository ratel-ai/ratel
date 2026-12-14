import { z } from "zod";
import { invalidParams, McpOperationError } from "@/lib/mcp/errors";
import { monitoringCaller } from "@/lib/mcp/operations/monitoring/deps";
import { projectScoped } from "@/lib/mcp/operations/params";
import { defineOperation, type McpOperation } from "@/lib/mcp/registry";
import { type AlertDraftDeps, draftAlert } from "@/lib/views/alerts/draft-actions";
import { ALERT_WORDS_MAX } from "@/lib/views/alerts/words";

/**
 * `draft_alert`: an alert drafted from a sentence, as the onboarding alert step drafts it. It saves
 * nothing; the caller keeps the draft with `change_alert` (create). It calls the project agent's
 * model, which Ratel pays for, so it mutates: an API key needs `mcp:write`.
 */
export function alertDraftOperations(deps: () => AlertDraftDeps = () => ({})): McpOperation[] {
  return [
    defineOperation({
      id: "draft_alert",
      domain: "writes",
      title: "Draft an alert from words",
      description:
        "Drafts one alert from a sentence: a name, a metric query, above or below, a threshold in the metric's unit (a rate from 0 to 1) and a window. summary reads the condition in words. Calls the project agent's model. Saves nothing: keep it with change_alert (create), adding destinationIds.",
      keywords: ["alert from words", "draft alert", "describe an alert", "natural language alert"],
      scope: "project",
      mutates: true,
      params: z.object({
        ...projectScoped,
        words: z
          .string()
          .trim()
          .min(1, "Say what the alert should watch.")
          .max(ALERT_WORDS_MAX, `The words have at most ${ALERT_WORDS_MAX} characters.`)
          .describe(
            `What the alert watches and when it fires, at most ${ALERT_WORDS_MAX} characters.`,
          ),
      }),
      async execute(ctx, params) {
        const caller = monitoringCaller(ctx);
        const result = await draftAlert(
          { projectId: caller.projectId, actor: caller.actor, words: params.words },
          deps(),
        );
        switch (result.status) {
          case "drafted":
            return {
              data: { draft: result.draft, summary: result.summary },
              hint: "Nothing is saved. Add it with change_alert (create).",
            };
          case "limited":
            throw new McpOperationError("rate_limited", result.message, {
              retryAfterSeconds: result.retryAfterSeconds,
            });
          case "not_set_up":
            throw new McpOperationError("unavailable", result.message, { reason: "not_set_up" });
          case "invalid":
            throw invalidParams(result.message);
          case "failed":
            throw new McpOperationError("unavailable", result.message, { reason: "draft_failed" });
        }
      },
    }),
  ];
}
