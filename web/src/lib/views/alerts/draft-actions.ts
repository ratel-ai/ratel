import type { TextModel } from "@/lib/contracts/models";
import { providersForProject } from "@/lib/platform/provider-routing";
import { models } from "@/lib/readings/models";
import { runAgentDraft } from "@/lib/views/ask/agent-draft";
import type { AskDb } from "@/lib/views/ask/store";
import { conditionText } from "./format";
import { type AlertWordsDraft, alertWordsRequest, parseAlertWords, wordsProblem } from "./words";

/**
 * An alert drafted from the person's words, on the project agent's model (`alert_draft`), under
 * the limits of Ask in words (`runAgentDraft`). It saves nothing: the person reads the draft,
 * changes it and adds it with `changeAlert`. A message never holds a query: the model picks a
 * metric, and the draft's query is built from it.
 */

export type AlertDraftResult =
  | { status: "drafted"; draft: AlertWordsDraft; summary: string }
  | { status: "not_set_up"; message: string }
  | { status: "invalid"; message: string }
  | { status: "limited"; message: string; retryAfterSeconds: number }
  | { status: "failed"; message: string };

export interface AlertDraftDeps {
  /** Null: this deployment has no model. Default: the model kit's `alert_draft`. */
  model?: TextModel | null;
  db?: AskDb;
  now?: () => Date;
}

const MAX_TOKENS = 400;
const NOT_SET_UP = "Drafting an alert needs a model, and this deployment has none.";
const FAILED = "Could not turn that into an alert. Say it in other words, or pick a suggestion.";

export async function draftAlert(
  input: { projectId: string; actor: string; surface: "console" | "mcp"; words: string },
  deps: AlertDraftDeps = {},
): Promise<AlertDraftResult> {
  const problem = wordsProblem(input.words);
  if (problem) return { status: "invalid", message: problem };
  const model =
    deps.model === undefined
      ? models.text("alert_draft", {
          claude: (await providersForProject(input.projectId, { db: deps.db })).claude,
        })
      : deps.model;
  if (!model) return { status: "not_set_up", message: NOT_SET_UP };
  const answer = await runAgentDraft({
    projectId: input.projectId,
    actor: input.actor,
    surface: input.surface,
    target: "alert",
    words: input.words.trim(),
    model,
    request: {
      ...alertWordsRequest(input.words),
      maxTokens: MAX_TOKENS,
      effort: "low",
      timeoutMs: 30_000,
      maxRetries: 1,
    },
    now: (deps.now ?? (() => new Date()))(),
    ...(deps.db ? { db: deps.db } : {}),
  });
  if (answer.status === "limited") return answer;
  const parsed =
    answer.status === "answered" ? parseAlertWords(answer.text) : { ok: false as const };
  if (!parsed.ok) return { status: "failed", message: FAILED };
  return {
    status: "drafted",
    draft: parsed.draft,
    summary: conditionText(parsed.draft, parsed.draft),
  };
}
