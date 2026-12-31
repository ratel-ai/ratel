import type { Logger } from "pino";
import type { z } from "zod";
import type { McpAuthContext } from "@/lib/mcp/auth";
import type { DispatchResult } from "@/lib/mcp/dispatch";
import type { ApiKeyScope } from "@/lib/platform/api-keys/scopes";

/**
 * The internal operation registry behind the MCP tools.
 *
 * Every capability is an `McpOperation`, and `lib/mcp/server.ts` publishes each
 * one as its own MCP tool. An earlier revision put three meta-tools in front of
 * this registry (`search_operations` / `execute_operation`) to keep the schema
 * cost down; that trade was made deliberately and then reversed, because thirty
 * tools is an ordinary number for a client to render and a model to choose
 * from, and the indirection cost a round trip per call. The measured price of
 * going flat is about 11k tokens of schema in every prompt, near the 8-10k the
 * old design predicted.
 *
 * The registry survived the change: it is what makes the contract test and a
 * single dispatch pipeline possible, whatever façade sits in front of it.
 */
export type OperationDomain =
  | "scope"
  | "catalog"
  | "observability"
  | "improvement"
  | "account"
  | "joins"
  | "writes"
  /** Ratel sandbox: versions and runs of a pushed agent (`sandbox_*`). */
  | "sandboxes"
  /** Eval cases, eval runs and comparisons on Ratel sandbox (`evals_*`). */
  | "evals"
  /** A project's linked GitHub repositories (`repository_*`). */
  | "repositories"
  /** The onboarding flow (`onboarding_*`, `create_project`). */
  | "onboarding";

export const OPERATION_DOMAINS: readonly OperationDomain[] = [
  "scope",
  "catalog",
  "observability",
  "improvement",
  "account",
  "joins",
  "writes",
  "sandboxes",
  "evals",
  "repositories",
  "onboarding",
];

/** What the operation needs resolved and authorized before it runs. */
export type OperationScope = "project" | "organization" | "none";

/**
 * What an operation can give of captured text: the words of a customer's traffic (prompts, messages,
 * tool arguments and results, search queries), and text that a model wrote from them.
 *
 * - `none`: no answer holds it, for any params.
 * - `checked`: the operation asks `operations/content-access.ts` for each caller, and leaves the text
 *   out or refuses the params that read it.
 * - `required`: its answer can hold it. Dispatch refuses an API key with no content access.
 */
export type ContentAccess = "none" | "checked" | "required";

export interface OperationContext {
  auth: McpAuthContext;
  /**
   * The authorized project. Empty string only for `scope: "none"` operations,
   * which must not read it.
   */
  projectId: string;
  organizationId: string | null;
  logger: Logger;
  /**
   * The result renders in an MCP Apps view: `mcpApps` is on for the
   * caller and this tool is bound to one. Only then may an operation spend a
   * read on `OperationResult.view`.
   */
  forView?: boolean;
  /**
   * Another operation, called through dispatch as the same caller on the same project, with its own
   * scope, flag and access checks. For an operation that draws what others read (`show`).
   */
  call?: OperationCall;
}

/**
 * One operation called from another (OperationContext.call). With `forView`, the other also reads
 * its view model (OperationResult.view), when the caller draws from it.
 */
export type OperationCall = (
  operationId: string,
  params: Record<string, unknown>,
  options?: { forView?: boolean },
) => Promise<DispatchResult>;

export interface OperationResult {
  /** JSON-serializable payload, already summarized and capped. */
  data: unknown;
  /** True when any row cap or body truncation was applied anywhere in `data`. */
  truncated?: boolean;
  /** The bounded range actually queried, when the operation is windowed. */
  window?: { since: string; until: string };
  /** Drill-down guidance for the agent, e.g. which operation to call next. */
  hint?: string;
  /**
   * Data only the tool's view reads (with `forView`): the console's own model
   * of the thing, such as a session's SessionChat. It goes into the result's
   * `_meta["sh.ratel/view"]` and never into its text or structuredContent, so
   * the agent reads exactly what it read without views.
   */
  view?: Record<string, unknown>;
}

// A zod object schema whose parsed output is an object. Deliberately loose in
// the type parameter so operation modules can declare precise schemas without
// fighting variance at the registry boundary.
type AnyParamsSchema = z.ZodType<Record<string, unknown>>;

export interface McpOperation<Schema extends AnyParamsSchema = AnyParamsSchema> {
  /** snake_case, unique across the registry. */
  id: string;
  domain: OperationDomain;
  title: string;
  /** One or two sentences. Keyword-rich: `search_operations` matches on it. */
  description: string;
  /**
   * What Ratel's own agents need before their first call, such as the tables of a query language.
   * Their search gives it with the operation, one time in each run (`agents/tools/toolset.ts`). It
   * is not in the description: every MCP client would pay for it, and the search would rank by it.
   * Operations that share a guide have the same `id`, so a run gets it one time for all of them. The
   * text cannot be the key: it can have the time now.
   */
  guide?: { id: string; text: () => string };
  /** Extra discovery terms that do not belong in the prose description. */
  keywords?: readonly string[];
  scope: OperationScope;
  /**
   * Whether the operation changes state. Every operation declares this
   * explicitly (the contract test enforces it) so write access can be filtered
   * mechanically rather than by reading each implementation.
   */
  mutates: boolean;
  /**
   * What the operation can give of captured text. Decide it from the code: each field of the answer,
   * and each param that filters or searches text. When you are not sure, it is `required`.
   * `contract.test.ts` pins each value, and `content-marks.integration.test.ts` calls the tools.
   */
  contentAccess: ContentAccess;
  /**
   * The feature scope that an API key also needs, as the REST route of the same action asks
   * (`sandboxes:run`, `evals:write`, ...). Dispatch checks it next to `mcp:read` or `mcp:write`, so a
   * key reaches over MCP only what it reaches over REST. `contract.test.ts` pins each value.
   */
  apiKeyScope?: ApiKeyScope;
  /**
   * Called by an MCP Apps view through tools/call, not offered to an agent
   * (such as the replay's step content). Registered only with
   * `mcpApps` on, and marked `_meta.ui.visibility: ["app"]`, so the
   * server without views lists exactly what it did.
   */
  appOnly?: boolean;
  /**
   * Exists to draw its view (`show`): listed only to a client that shows views, with
   * `mcpApps` on and the tool bound to a view. A client without views, and the project's agent,
   * never get it.
   */
  viewsOnly?: boolean;
  /**
   * Only a signed-in person can use it, on their own things (their Overview layout): an API key
   * and the project's agent are refused, so the agent's toolset leaves it out.
   */
  personOnly?: boolean;
  /**
   * Reads or writes the words of Ratel's agents (threads, cards, memory, routines), which can come
   * from another organization than the project's: its call is an agent's text in the self-telemetry
   * export (`withAgentText`). Set by `operations/index.ts`.
   */
  agentText?: boolean;
  /** Params that hold a secret: never recorded with the call's telemetry. */
  secretParams?: readonly string[];
  params: Schema;
  /**
   * The operation's own rule on who may call it with these params (an admin-only change, for
   * example). Throws an `McpOperationError` to refuse. Dispatch runs it before `execute`, and a
   * card's accept runs it for the approver before the card's call runs (`agents/cards/rights.ts`),
   * so a card never does what its approver could not do directly.
   */
  authorize?(ctx: OperationContext, params: z.infer<Schema>): Promise<void>;
  execute(ctx: OperationContext, params: z.infer<Schema>): Promise<OperationResult>;
}

/**
 * Declare an operation with its params type inferred from its schema.
 *
 * Written inline in an `McpOperation[]` the schema widens to the default and
 * `execute` receives `Record<string, unknown>`, which throws away exactly the
 * type safety the zod schema exists to provide. Going through this helper lets
 * TypeScript infer `Schema` from `params` and type `execute`'s second argument
 * accordingly. The widening cast is confined to this one function, and it is
 * sound: dispatch only ever calls `execute` with output of that same `params`
 * schema.
 */
export function defineOperation<Schema extends AnyParamsSchema>(
  operation: McpOperation<Schema>,
): McpOperation {
  return operation as unknown as McpOperation;
}

export type Registry = ReadonlyMap<string, McpOperation>;

/**
 * Freeze the operation list into a lookup map, rejecting duplicate ids.
 *
 * A duplicate id would mean one operation silently shadows another. That kind
 * of failure shows up as an agent getting plausible answers from the wrong
 * query, so it throws at module load rather than at call time.
 */
export function buildRegistry(operations: readonly McpOperation[]): Registry {
  const map = new Map<string, McpOperation>();
  for (const operation of operations) {
    if (map.has(operation.id)) {
      throw new Error(`Duplicate MCP operation id: ${operation.id}`);
    }
    map.set(operation.id, operation);
  }
  return map;
}

/** Listed to every client: neither a view's own read (appOnly) nor a tool for views only. */
export function listedWithoutViews(operation: McpOperation): boolean {
  return !operation.appOnly && !operation.viewsOnly;
}

export function listOperations(registry: Registry): readonly McpOperation[] {
  return [...registry.values()];
}
