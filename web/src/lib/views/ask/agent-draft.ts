import type { TextModel, TextRequest } from "@/lib/contracts/models";
import { getDb } from "@/lib/platform/db/client";
import { getLogger } from "@/lib/platform/logger";
import { withProjectLogContext } from "@/lib/platform/project-log-context";
import { estimateTokens } from "@/lib/views/eval-gate/models";
import { askCallUsd } from "./model";
import { type AskDb, holdAsk, settleAsk } from "./store";

/**
 * One draft from words on the project agent's model (an alert, a scorer), under the limits of Ask
 * in words: it holds its place in `ask_requests` (a person's drafts a minute, an organization's
 * drafts and spend a day), calls the model once and settles what the call cost. The row keeps no
 * draft: an alert or a scorer is saved only when the person adds it.
 */

export type AgentDraftAnswer =
  | { status: "answered"; text: string }
  | { status: "limited"; message: string; retryAfterSeconds: number }
  | { status: "failed" };

export interface AgentDraftInput {
  projectId: string;
  actor: string;
  surface: "console" | "mcp";
  target: "alert" | "scorer";
  words: string;
  model: TextModel;
  request: TextRequest;
  now: Date;
  db?: AskDb;
}

const logger = getLogger("ask/agent-draft");

export async function runAgentDraft(input: AgentDraftInput): Promise<AgentDraftAnswer> {
  const db = input.db ?? getDb();
  const { request, model } = input;
  const reserveUsd = askCallUsd(model.model, {
    inputTokens: 2 * estimateTokens(request.system, request.user),
    outputTokens: request.maxTokens,
  });
  const held = await holdAsk(
    {
      projectId: input.projectId,
      actor: input.actor,
      surface: input.surface,
      target: input.target,
      dashboardId: null,
      words: input.words,
      model: model.model,
      reserveUsd,
      now: input.now,
    },
    db,
  );
  if (!held.ok) {
    return {
      status: "limited",
      message: held.message,
      retryAfterSeconds: Math.max(
        1,
        Math.ceil((held.resetsAt.getTime() - input.now.getTime()) / 1000),
      ),
    };
  }
  // A call that failed may still be charged: it keeps its reservation, as a widget draft does.
  let spent = { usd: reserveUsd, inputTokens: 0, outputTokens: 0 };
  try {
    const reply = await withProjectLogContext(input.projectId, () => model.complete(request));
    const usage = { inputTokens: reply.usage.inputTokens, outputTokens: reply.usage.outputTokens };
    spent = { usd: askCallUsd(model.model, usage), ...usage };
    return reply.stop === "end" ? { status: "answered", text: reply.text } : { status: "failed" };
  } catch (err) {
    logger.warn({ err, projectId: input.projectId, target: input.target }, "agent draft failed");
    return { status: "failed" };
  } finally {
    await settleAsk(held.askId, { ...spent, repairRounds: 0 }, null, db);
  }
}
