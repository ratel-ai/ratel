import { type McpOperationError, needsPerson } from "@/lib/mcp/errors";
import type { OperationContext } from "@/lib/mcp/registry";
import { apiKeyPolicy } from "@/lib/platform/api-keys/policy";
import {
  supplementaryReadTimeoutMs,
  withStatementTimeout,
} from "@/lib/platform/db/statement-timeout";
import { getLogger } from "@/lib/platform/logger";
import { codeOrWithheld } from "@/lib/synthesis/rql/domain/error-code";
import { contentOptIn } from "@/lib/views/session-replay/runs";

/**
 * Who may read captured end-user text over MCP: asks, answers, messages,
 * search queries, tool arguments and results, SDK payloads, the agent's own
 * phrases.
 *
 * An OAuth caller is a signed-in member, and reads it as the console shows it
 * to them. An API key is an `rtl_` ingest key that lives in the customer's
 * runtime, so it reads it only once the project has turned content reading on
 * (`contentOptIn`, the session replay setting in project Settings). Every tool
 * that returns such text asks here, so the rule lives in one place.
 *
 * A withheld result keeps everything else (names, timing, counts, status),
 * leaves the text out or null and says so with `contentWithheld: true` and
 * `CONTENT_WITHHELD_HINT`.
 */

const logger = getLogger("mcp/content-access");

export interface ContentAccessDeps {
  /** The project's content opt-in, as Settings stores it. */
  contentOptIn: (projectId: string) => Promise<boolean>;
}

export const CONTENT_WITHHELD_HINT =
  "Captured text is shown to signed-in members, or to API keys with the content permission once content reading is turned on in project Settings.";

/** The project Settings page, where content reading is turned on. */
export function contentSettingsPath(projectId: string): string {
  return `/project/${encodeURIComponent(projectId)}/settings`;
}

/** What a person does so this caller may read or copy captured text. */
export const CONTENT_PERSON_STEP =
  "A project admin turns on content reading in project Settings, and the API key needs the content permission.";

/** What a person does about withheld text, and the project Settings page where they do it. */
export function contentPersonStep(
  projectId: string,
  link: (path: string) => string | null,
): { personStep: string; consoleUrl: string | null } {
  return { personStep: CONTENT_PERSON_STEP, consoleUrl: link(contentSettingsPath(projectId)) };
}

/**
 * What a result carries when its text was withheld: the person's step and the Settings link,
 * the link left out when this deployment has none. Nothing when the text was returned.
 */
export function withheldStep(
  content: boolean,
  projectId: string,
  link: (path: string) => string | null,
): { personStep?: string; consoleUrl?: string } {
  if (content) return {};
  const step = contentPersonStep(projectId, link);
  return {
    personStep: step.personStep,
    ...(step.consoleUrl ? { consoleUrl: step.consoleUrl } : {}),
  };
}

/** `CONTENT_WITHHELD_HINT` with the Settings link, when there is one. */
export function contentWithheldHint(projectId: string, link: (path: string) => string | null) {
  const url = link(contentSettingsPath(projectId));
  return url ? `${CONTENT_WITHHELD_HINT} Settings: ${url}` : CONTENT_WITHHELD_HINT;
}

/** A refusal to copy captured text, with what a person does and the Settings link. */
export function noContentAccess(
  message: string,
  projectId: string,
  link: (path: string) => string | null,
): McpOperationError {
  return needsPerson("forbidden", message, {
    reason: "no_content_access",
    personStep: CONTENT_PERSON_STEP,
    consoleUrl: link(contentSettingsPath(projectId)),
  });
}

/** The opt-in read under the short supplementary timeout: it gates text, it is never the answer. */
export function readContentOptIn(projectId: string): Promise<boolean> {
  return withStatementTimeout((db) => contentOptIn(projectId, db), {
    operation: "mcp_content_opt_in",
    timeoutMs: supplementaryReadTimeoutMs(),
  });
}

export const defaultContentAccessDeps: ContentAccessDeps = { contentOptIn: readContentOptIn };

/**
 * The credential half of the rule (RC-585): a signed-in member always passes,
 * the project's agent passes (it still needs the project's opt-in, as a key does),
 * an API key only with its own `content:read` scope, so a read-only key never
 * sees end-user text unless it was given that too. A tool with its own
 * opt-in rule (the session page's, in `ship.ts`) still asks this first.
 */
export function credentialMayReadContent(auth: OperationContext["auth"]): boolean {
  if (auth.kind === "api-key") return apiKeyPolicy(auth.scopes).allows("content:read");
  return true;
}

/**
 * Whether this caller may read captured text in this project. A failed opt-in
 * read is logged and withholds the text: the call still answers, without it.
 */
export async function mayReadContent(
  ctx: Pick<OperationContext, "auth" | "projectId">,
  deps: ContentAccessDeps,
): Promise<boolean> {
  if (ctx.auth.kind === "oauth") return true;
  if (!credentialMayReadContent(ctx.auth)) return false;
  try {
    return await deps.contentOptIn(ctx.projectId);
  } catch (err) {
    logger.error(
      { err, project_id: ctx.projectId },
      "content opt-in read failed; captured text withheld",
    );
    return false;
  }
}

/**
 * Whether text that a tool can only leave out for an API key is left out: names and summaries that a
 * model wrote, error messages. A member and the project's agent read them.
 */
export async function withheldFromKey(
  ctx: Pick<OperationContext, "auth" | "projectId">,
  deps: ContentAccessDeps,
): Promise<boolean> {
  return ctx.auth.kind === "api-key" && !(await mayReadContent(ctx, deps));
}

/**
 * Whether this caller may copy captured text into a dataset row or an eval case. A copy is sent to
 * the sandbox and to the judge on every run, so it is Ratel reading the text: it needs the
 * project's opt-in for every caller, a signed-in member too, as the console asks. An API key also
 * needs its `content:read` scope. A failed opt-in read refuses the copy.
 */
export async function mayCopyContent(
  ctx: Pick<OperationContext, "auth" | "projectId">,
  deps: ContentAccessDeps,
): Promise<boolean> {
  if (!credentialMayReadContent(ctx.auth)) return false;
  try {
    return await deps.contentOptIn(ctx.projectId);
  } catch (err) {
    logger.error(
      { err, project_id: ctx.projectId },
      "content opt-in read failed; no captured text copied",
    );
    return false;
  }
}

/** The experiment attribute carrying the search an end user ran (`selection-view.ts` reads it). */
export const EXPERIMENT_QUERY_ATTRIBUTE = "ratel.experiment.query";

/** The experiment attributes that hold an id, an arm, a role or a measure. Any other can hold text. */
const EXPERIMENT_FACTS: ReadonlySet<string> = new Set(
  [
    "agreement.exact_order",
    "agreement.jaccard_at_k",
    "agreement.k",
    "agreement.overlap_count",
    "agreement.top",
    "arm",
    "effective_arm",
    "fallback.effective_arm",
    "id",
    "invocation.age_ms",
    "invocation.attributed",
    "invocation.rank",
    "invocation.tool_id",
    "iteration",
    "name",
    "outcome.score",
    "result_ids",
    "result_scores",
    "role",
    "selection_id",
    "served.arm",
    "served.duration_ms",
    "served.hit_count",
    "shadow.arm",
    "shadow.duration_ms",
    "shadow.hit_count",
  ].map((name) => `ratel.experiment.${name}`),
);

/**
 * Experiment attributes as a caller may read them, when `content` is what `mayReadContent` said: an
 * API key with no access reads the facts above, the project's agent every key but the query.
 */
export function experimentAttributesFor(
  attributes: Readonly<Record<string, unknown>>,
  content: boolean,
  auth: OperationContext["auth"],
): Readonly<Record<string, unknown>> {
  if (content) return attributes;
  const reads = (key: string) =>
    auth.kind === "api-key" ? EXPERIMENT_FACTS.has(key) : key !== EXPERIMENT_QUERY_ATTRIBUTE;
  return Object.fromEntries(Object.entries(attributes).filter(([key]) => reads(key)));
}

/** The error type of a failed step: an API key with no content access reads it as a code. */
export function errorTypeFor<T extends string | null>(
  type: T,
  content: boolean,
  auth: OperationContext["auth"],
): T | string {
  return type === null || content || auth.kind !== "api-key" ? type : codeOrWithheld(type);
}

/** The marker a withheld result carries; nothing when the text was returned. */
export function withheldMarker(content: boolean): { contentWithheld?: true } {
  return content ? {} : { contentWithheld: true };
}

/**
 * A hint that leads with why text is missing when it was withheld. Given the project and a
 * console link, it also links project Settings (`contentWithheldHint`).
 */
export function contentHint(
  content: boolean,
  hint: string | undefined,
  settings?: { projectId: string; link: (path: string) => string | null },
): string | undefined {
  if (content) return hint;
  const withheld = settings
    ? contentWithheldHint(settings.projectId, settings.link)
    : CONTENT_WITHHELD_HINT;
  return hint ? `${withheld} ${hint}` : withheld;
}
