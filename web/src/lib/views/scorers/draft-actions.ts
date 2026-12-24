import type { TextModel } from "@/lib/contracts/models";
import { providersForProject } from "@/lib/platform/provider-routing";
import { models } from "@/lib/readings/models";
import { runAgentDraft } from "@/lib/views/ask/agent-draft";
import type { AskDb } from "@/lib/views/ask/store";
import {
  parseScorerWords,
  type ScorerWordsDraft,
  scorerWordsProblem,
  scorerWordsRequest,
} from "./words";

/**
 * A scorer drafted from the person's words, on the project agent's model (`scorer_draft`), under
 * the limits of Ask in words (`runAgentDraft`). It saves nothing: the person reads the criteria,
 * changes them and adds the scorer with `changeScorer`.
 */

export type ScorerDraftResult =
  | { status: "drafted"; draft: ScorerWordsDraft }
  | { status: "not_set_up"; message: string }
  | { status: "invalid"; message: string }
  | { status: "limited"; message: string; retryAfterSeconds: number }
  | { status: "failed"; message: string };

export interface ScorerDraftDeps {
  /** Null: this deployment has no model. Default: the model kit's `scorer_draft`. */
  model?: TextModel | null;
  db?: AskDb;
  now?: () => Date;
}

const MAX_TOKENS = 500;
const NOT_SET_UP = "Drafting a scorer needs a model, and this deployment has none.";
const FAILED = "Could not turn that into a scorer. Say it in other words, or pick a suggestion.";

export async function draftScorer(
  input: { projectId: string; actor: string; surface: "console" | "mcp"; words: string },
  deps: ScorerDraftDeps = {},
): Promise<ScorerDraftResult> {
  const problem = scorerWordsProblem(input.words);
  if (problem) return { status: "invalid", message: problem };
  const model =
    deps.model === undefined
      ? models.text("scorer_draft", {
          claude: (await providersForProject(input.projectId, { db: deps.db })).claude,
        })
      : deps.model;
  if (!model) return { status: "not_set_up", message: NOT_SET_UP };
  const answer = await runAgentDraft({
    projectId: input.projectId,
    actor: input.actor,
    surface: input.surface,
    target: "scorer",
    words: input.words.trim(),
    model,
    request: {
      ...scorerWordsRequest(input.words),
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
    answer.status === "answered" ? parseScorerWords(answer.text) : { ok: false as const };
  if (!parsed.ok) return { status: "failed", message: FAILED };
  return { status: "drafted", draft: parsed.draft };
}
