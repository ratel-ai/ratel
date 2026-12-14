import { z } from "zod";
import { onboardingFlowEnabled } from "@/lib/console/onboarding/flow/gate";
import { forbidden, invalidParams, McpOperationError } from "@/lib/mcp/errors";
import { mcpActor } from "@/lib/mcp/operations/health";
import { monitoringCaller } from "@/lib/mcp/operations/monitoring/deps";
import { projectScoped } from "@/lib/mcp/operations/params";
import { defineOperation, type McpOperation, type OperationContext } from "@/lib/mcp/registry";
import { type AlertDraftDeps, draftAlert } from "@/lib/views/alerts/draft-actions";
import { ALERT_WORDS_MAX } from "@/lib/views/alerts/words";
import { draftScorer, type ScorerDraftDeps } from "@/lib/views/scorers/draft-actions";
import { SCORER_WORDS_MAX } from "@/lib/views/scorers/words";

/**
 * `draft_alert` and `draft_scorer`: one alert or one scorer drafted from a sentence on the project
 * agent's model, as the onboarding flow's steps draft them. They exist with the onboarding tools
 * (`onboardingFlow`). They save nothing: the caller keeps a draft with `change_alert` or
 * `change_scorer`. Each is a model call Ratel pays for, under the limits of Ask in words, so they
 * mutate: an API key needs `mcp:write`.
 */
export function agentDraftOperations(
  deps: () => AlertDraftDeps & ScorerDraftDeps = () => ({}),
  enabled: typeof onboardingFlowEnabled = onboardingFlowEnabled,
): McpOperation[] {
  /** Listed when the flag is on in any of the caller's organizations: checked for this project too. */
  const requireOn = async (ctx: OperationContext) => {
    const on = await enabled({
      ...(ctx.organizationId ? { organizationId: ctx.organizationId } : {}),
      projectId: ctx.projectId,
      actor: mcpActor(ctx.auth, ctx.projectId),
    });
    if (!on) throw forbidden("The onboarding flow is off for this project.");
  };
  return [
    defineOperation({
      id: "draft_alert",
      domain: "writes",
      title: "Draft an alert from words",
      description:
        "Drafts one alert from a sentence, or from a description of the agent: a name, a metric query, above or below, a threshold in the metric's unit (a rate from 0 to 1) and a window. summary reads the condition in words. Calls the project agent's model, under the limits of draft_widgets. Saves nothing: keep it with change_alert (create), adding destinationIds.",
      keywords: ["alert from words", "draft alert", "describe an alert", "natural language alert"],
      scope: "project",
      mutates: true,
      params: z.object({
        ...projectScoped,
        words: wordsParam(ALERT_WORDS_MAX, "What the alert watches and when it fires"),
      }),
      async execute(ctx, params) {
        await requireOn(ctx);
        const caller = monitoringCaller(ctx);
        const result = await draftAlert(
          { projectId: caller.projectId, actor: caller.actor, surface: "mcp", words: params.words },
          deps(),
        );
        if (result.status !== "drafted") throw refusal(result);
        return {
          data: { draft: result.draft, summary: result.summary },
          hint: "Nothing is saved. Add it with change_alert (create).",
        };
      },
    }),
    defineOperation({
      id: "draft_scorer",
      domain: "writes",
      title: "Draft a scorer from words",
      description:
        "Drafts one scorer from a sentence, or from a description of the agent: a name and the criteria a judge checks each run against, pass or fail. Calls the project agent's model, under the limits of draft_widgets. Saves nothing: keep it with change_scorer (create) as a judge scorer with these criteria as its prompt.",
      keywords: ["scorer from words", "draft scorer", "describe a scorer", "criteria from words"],
      scope: "project",
      mutates: true,
      params: z.object({
        ...projectScoped,
        words: wordsParam(SCORER_WORDS_MAX, "What a good run does, or what the agent does"),
      }),
      async execute(ctx, params) {
        await requireOn(ctx);
        const caller = monitoringCaller(ctx);
        const result = await draftScorer(
          { projectId: caller.projectId, actor: caller.actor, surface: "mcp", words: params.words },
          deps(),
        );
        if (result.status !== "drafted") throw refusal(result);
        return {
          data: { draft: result.draft },
          hint: "Nothing is saved. Add it with change_scorer (create).",
        };
      },
    }),
  ];
}

function wordsParam(max: number, what: string) {
  return z
    .string()
    .trim()
    .min(1, `Say it: ${what.toLowerCase()}.`)
    .max(max, `The words have at most ${max} characters.`)
    .describe(`${what}, at most ${max} characters.`);
}

type Refused =
  | { status: "limited"; message: string; retryAfterSeconds: number }
  | { status: "not_set_up" | "invalid" | "failed"; message: string };

function refusal(result: Refused): Error {
  switch (result.status) {
    case "limited":
      return new McpOperationError("rate_limited", result.message, {
        retryAfterSeconds: result.retryAfterSeconds,
      });
    case "not_set_up":
      return new McpOperationError("unavailable", result.message, { reason: "not_set_up" });
    case "invalid":
      return invalidParams(result.message);
    case "failed":
      return new McpOperationError("unavailable", result.message, { reason: "draft_failed" });
  }
}
