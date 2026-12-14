import type { TextModel } from "@/lib/contracts/models";
import { getLogger } from "@/lib/platform/logger";
import { models } from "@/lib/readings/models";
import { conditionText } from "./format";
import { type AlertWordsDraft, alertWordsRequest, parseAlertWords, wordsProblem } from "./words";

/**
 * An alert drafted from the person's words, on the project agent's model (`alert_draft`). It
 * saves nothing: the person reads the draft, changes it and adds it with `changeAlert`. A message
 * never holds a query: the model picks a metric, and the draft's query is built from it.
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
  now?: () => Date;
}

/** Drafts one person may ask for in one minute: each is a model call Ratel pays for. */
export const ALERT_DRAFTS_PER_MINUTE = 10;
const MAX_TOKENS = 400;
const NOT_SET_UP = "Drafting an alert needs a model, and this deployment has none.";
const FAILED = "Could not turn that into an alert. Say it in other words, or pick a suggestion.";
const LIMITED = "Too many drafts in a minute. Wait a moment, then ask again.";

const logger = getLogger("alerts/draft");

/** The drafts of each person in the current minute, by `<actor>|<minute>`. In memory: one server's count. */
const recent = new Map<string, number>();

export async function draftAlert(
  input: { projectId: string; actor: string; words: string },
  deps: AlertDraftDeps = {},
): Promise<AlertDraftResult> {
  const problem = wordsProblem(input.words);
  if (problem) return { status: "invalid", message: problem };
  const model = deps.model === undefined ? models.text("alert_draft") : deps.model;
  if (!model) return { status: "not_set_up", message: NOT_SET_UP };
  const now = (deps.now ?? (() => new Date()))();
  const minute = Math.floor(now.getTime() / 60_000);
  const key = `${input.actor}|${minute}`;
  const count = recent.get(key) ?? 0;
  if (count >= ALERT_DRAFTS_PER_MINUTE) {
    return {
      status: "limited",
      message: LIMITED,
      retryAfterSeconds: Math.max(1, Math.ceil(((minute + 1) * 60_000 - now.getTime()) / 1000)),
    };
  }
  forgetOlder(minute);
  recent.set(key, count + 1);
  try {
    const reply = await model.complete({
      ...alertWordsRequest(input.words),
      maxTokens: MAX_TOKENS,
      effort: "low",
      timeoutMs: 30_000,
      maxRetries: 1,
    });
    const parsed = reply.stop === "end" ? parseAlertWords(reply.text) : { ok: false as const };
    if (!parsed.ok) return { status: "failed", message: FAILED };
    return {
      status: "drafted",
      draft: parsed.draft,
      summary: conditionText(parsed.draft, parsed.draft),
    };
  } catch (err) {
    logger.warn({ err, projectId: input.projectId }, "alert draft failed");
    return { status: "failed", message: FAILED };
  }
}

/** For tests: start every person's minute again. */
export function resetAlertDraftLimits(): void {
  recent.clear();
}

function forgetOlder(minute: number): void {
  for (const key of recent.keys()) {
    if (Number(key.slice(key.lastIndexOf("|") + 1)) < minute) recent.delete(key);
  }
}
