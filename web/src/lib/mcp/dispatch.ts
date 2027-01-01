import type { Logger } from "pino";
import { reservedKeyProblem } from "@/lib/contracts/json-text";
import { withAgentText } from "@/lib/contracts/self-telemetry";
import type { McpAuthContext } from "@/lib/mcp/auth";
import { authOrganizationId, membershipFor } from "@/lib/mcp/auth";
import {
  forbidden,
  invalidParams,
  isStatementTimeout,
  type McpErrorBody,
  McpOperationError,
  notFound,
  timeout,
  unknownOperation,
} from "@/lib/mcp/errors";
import {
  type ContentAccessDeps,
  defaultContentAccessDeps,
  mayReadContent,
  noContentAccess,
} from "@/lib/mcp/operations/content-access";
import { consoleUrl } from "@/lib/mcp/public-origin";
import type { McpOperation, OperationContext, OperationResult, Registry } from "@/lib/mcp/registry";
import { traceMcpToolCall } from "@/lib/mcp/telemetry/trace-tool-call";
import { apiKeyPolicy } from "@/lib/platform/api-keys/policy";
import { mcpOperationScope } from "@/lib/platform/api-keys/routes";
import { missingScopeMessage } from "@/lib/platform/api-keys/scopes";
import {
  currentLogContext,
  getLogger,
  type LogContext,
  runWithLogContext,
} from "@/lib/platform/logger";
import { organizationOnHold, projectOnHold } from "@/lib/platform/org-hold/state";

export interface DispatchSuccess {
  ok: true;
  operation_id: string;
  data: unknown;
  truncated?: boolean;
  window?: { since: string; until: string };
  hint?: string;
  /** OperationResult.view; the server moves it to the result's _meta (lib/mcp/server.ts asToolResult). */
  view?: Record<string, unknown>;
}

export type DispatchResult = DispatchSuccess | McpErrorBody;

export interface DispatchDeps {
  registry: Registry;
  auth: McpAuthContext;
  logger?: Logger;
  /** Emitted once per dispatch, success or failure. */
  /** Resolves a project's owning organization, for OAuth membership checks. */
  projectOwner?: ProjectOwnerLookup;
  onOutcome?: (outcome: {
    operationId: string;
    code: "ok" | McpErrorBody["error"];
    durationMs: number;
    mutates: boolean;
    truncated: boolean;
  }) => void;
  now?: () => number;
  /** Whether the project or organization is on hold; absent, the stored holds. */
  onHold?: (scope: ResolvedScope, auth: McpAuthContext) => Promise<boolean>;
  /** The result renders in an MCP Apps view (OperationContext.forView). */
  forView?: boolean;
  /** The project's content setting; absent, the stored one. */
  contentOptIn?: ContentAccessDeps["contentOptIn"];
}

/**
 * Resolve and authorize the project an operation will act on.
 *
 * An API key is bound to exactly one project, so an omitted `projectId` is
 * filled in and a *different* one is refused rather than quietly redirected.
 * Silently retargeting would hand an agent data it did not ask for and cannot
 * tell apart from what it did.
 */
export interface ResolvedScope {
  projectId: string;
  organizationId: string | null;
}

/**
 * Which organization owns a project. Injected so dispatch stays testable and so
 * the lookup happens once per call rather than inside each operation.
 */
export type ProjectOwnerLookup = (projectId: string) => Promise<{ organizationId: string } | null>;

export function resolveScope(
  auth: McpAuthContext,
  operation: McpOperation,
  requested: string | undefined,
): ResolvedScope {
  if (operation.scope === "none") {
    return { projectId: "", organizationId: authOrganizationId(auth) };
  }

  if (auth.kind === "project-agent") {
    // The project's agent acts as the project's service identity (ADR-0016): its own project only.
    if (operation.scope === "organization") {
      throw forbidden("The project agent cannot use organization-wide operations.");
    }
    if (requested && requested !== auth.projectId) {
      throw forbidden("The project agent acts on its own project only. Omit projectId.");
    }
    return { projectId: auth.projectId, organizationId: authOrganizationId(auth) };
  }

  if (auth.kind === "api-key") {
    if (requested && requested !== auth.projectId) {
      throw forbidden(
        "This API key is scoped to a single project. Omit projectId, or use a key for the project you meant.",
      );
    }
    return { projectId: auth.projectId, organizationId: authOrganizationId(auth) };
  }

  // OAuth callers reach many projects, so the target is never implicit.
  if (!requested) {
    throw invalidParams(
      "projectId is required for this operation. Call list_projects to see the projects you can reach.",
    );
  }
  // Membership is checked in `authorizeProject`, which needs a lookup and so
  // cannot run here; this returns the request's intent, not its authorization.
  return { projectId: requested, organizationId: null };
}

/**
 * Confirm an OAuth caller may act on the project they named.
 *
 * A token proves identity, never access. Both "no such project" and "a project
 * in an organization you are not a member of" return `not_found`: telling them
 * apart would turn this into an id-enumeration oracle, letting anyone with a
 * valid login probe which UUIDs exist across other tenants.
 */
export async function authorizeProject(
  auth: McpAuthContext,
  scope: ResolvedScope,
  lookup: ProjectOwnerLookup,
): Promise<ResolvedScope> {
  if (auth.kind !== "oauth" || !scope.projectId) return scope;

  const owner = await lookup(scope.projectId);
  if (!owner) throw notFound("project");

  const membership = membershipFor(auth, owner.organizationId);
  if (!membership) throw notFound("project");

  return { projectId: scope.projectId, organizationId: owner.organizationId };
}

async function scopeOnHold(scope: ResolvedScope, auth: McpAuthContext): Promise<boolean> {
  const organizationId = scope.organizationId ?? authOrganizationId(auth);
  if (organizationId !== null && (await organizationOnHold(organizationId))) return true;
  return scope.projectId
    ? projectOnHold({ id: scope.projectId, organizationId: organizationId ?? "" })
    : false;
}

export async function dispatchOperation(
  operationId: string,
  rawParams: unknown,
  deps: DispatchDeps,
): Promise<DispatchResult> {
  const now = deps.now ?? Date.now;
  const startedAt = now();
  const logger = deps.logger ?? getLogger("mcp");
  const operation = deps.registry.get(operationId);

  const finish = (result: DispatchResult): DispatchResult => {
    deps.onOutcome?.({
      operationId,
      code: result.ok ? "ok" : result.error,
      durationMs: now() - startedAt,
      mutates: operation?.mutates ?? false,
      truncated: result.ok ? result.truncated === true : false,
    });
    return result;
  };

  if (!operation) {
    // Unreachable through MCP: every tool is registered from this same
    // registry, so the transport rejects an unknown name before dispatch sees
    // it. Kept as a guard for direct callers (tests, any future transport).
    return finish(unknownOperation(operationId).toBody());
  }

  try {
    const params = (rawParams ?? {}) as Record<string, unknown>;
    const requestedProjectId = typeof params.projectId === "string" ? params.projectId : undefined;
    // An API key reaches only the tools its scopes allow (RC-585): reading
    // tools need `mcp:read`, changing ones `mcp:write`. Checked before the
    // project is resolved, so a refusal reveals nothing about it.
    const missingScope = apiKeyScopeRefusal(deps.auth, operation);
    if (missingScope) throw missingScope;
    let scope = resolveScope(deps.auth, operation, requestedProjectId);
    if (deps.projectOwner) {
      scope = await authorizeProject(deps.auth, scope, deps.projectOwner);
    }

    const noContent = await contentAccessRefusal(deps.auth, operation, deps.contentOptIn);
    if (noContent) throw noContent;

    // On hold until it opens (lib/platform/org-hold): a project key may read, nobody else may call.
    if (
      (operation.mutates || deps.auth.kind === "oauth") &&
      (await (deps.onHold ?? scopeOnHold)(scope, deps.auth))
    ) {
      throw new McpOperationError("unavailable", "This workspace is not open yet.", {
        reason: "on_hold",
      });
    }

    const reserved = reservedKeyProblem(params);
    if (reserved) return finish(invalidParams(reserved).toBody());
    const parsed = operation.params.safeParse(params);
    if (!parsed.success) {
      return finish(
        invalidParams(
          "One or more parameters are invalid.",
          parsed.error.issues.map((issue) => ({
            path: issue.path.join("."),
            message: issue.message,
          })),
        ).toBody(),
      );
    }

    const ctx: OperationContext = {
      auth: deps.auth,
      projectId: scope.projectId,
      organizationId: scope.organizationId,
      logger,
      ...(deps.forView ? { forView: true } : {}),
      // The same caller on the same project, through every check of its own. One tool call has
      // one outcome: the inner calls report none.
      call: (operationId, callParams, options = {}) =>
        dispatchOperation(
          operationId,
          scope.projectId ? { ...callParams, projectId: scope.projectId } : callParams,
          {
            registry: deps.registry,
            auth: deps.auth,
            logger,
            projectOwner: deps.projectOwner,
            onHold: deps.onHold,
            contentOptIn: deps.contentOptIn,
            now: deps.now,
            forView: options.forView === true,
          },
        ),
    };
    await operation.authorize?.(ctx, parsed.data);
    const call = {
      toolName: operation.id,
      args: withoutSecrets(parsed.data, operation.secretParams),
      auth: deps.auth,
      ...scope,
    };
    const traced = () =>
      traceMcpToolCall(call, () =>
        runWithLogContext(logContextOf(scope), () => operation.execute(ctx, parsed.data)),
      );
    const result: OperationResult =
      operation.agentText || deps.auth.kind === "project-agent"
        ? await withAgentText(traced)
        : await traced();

    return finish({
      ok: true,
      operation_id: operation.id,
      data: result.data,
      ...(result.truncated ? { truncated: true } : {}),
      ...(result.window ? { window: result.window } : {}),
      ...(result.hint ? { hint: result.hint } : {}),
      ...(deps.forView && result.view ? { view: result.view } : {}),
    });
  } catch (error) {
    if (error instanceof McpOperationError) return finish(error.toBody());
    if (isStatementTimeout(error)) return finish(timeout().toBody());

    // Never surface an internal failure's text: it can carry SQL fragments and
    // identifiers from other tenants. Log it with full context instead.
    logger.error({ err: error, operation_id: operation.id }, "mcp operation failed");
    return finish(
      new McpOperationError(
        "internal",
        "The operation failed unexpectedly. The error has been logged.",
      ).toBody(),
    );
  }
}

/**
 * An API key reaches only the tools its scopes allow (RC-585): reading tools need `mcp:read`,
 * changing ones `mcp:write`, and a tool with a feature scope needs that too. Null for any other
 * credential, or when the key has every scope it needs.
 */
export function apiKeyScopeRefusal(
  auth: McpAuthContext,
  operation: Pick<McpOperation, "mutates" | "apiKeyScope">,
): McpOperationError | null {
  if (auth.kind !== "api-key") return null;
  const policy = apiKeyPolicy(auth.scopes);
  for (const needed of [mcpOperationScope(operation), operation.apiKeyScope]) {
    if (needed && !policy.allows(needed)) return forbidden(missingScopeMessage(needed));
  }
  return null;
}

/**
 * An API key with no content access reaches only the tools that declare they give none or check
 * their caller (`McpOperation.contentAccess`). Any other value refuses, so a tool is closed until it
 * is marked. Null for any other credential. The project's setting is read only for a key with the
 * content scope on a tool that requires it.
 */
export async function contentAccessRefusal(
  auth: McpAuthContext,
  operation: Pick<McpOperation, "id" | "contentAccess">,
  contentOptIn: ContentAccessDeps["contentOptIn"] = defaultContentAccessDeps.contentOptIn,
): Promise<McpOperationError | null> {
  if (auth.kind !== "api-key") return null;
  if (operation.contentAccess === "none" || operation.contentAccess === "checked") return null;
  const { projectId } = auth;
  if (await mayReadContent({ auth, projectId }, { contentOptIn })) return null;
  return noContentAccess(
    `${operation.id} can show captured text, and this API key has no access to it.`,
    projectId,
    consoleUrl,
  );
}

/**
 * The log context of one operation: each log line and model call names its project. The request of
 * an OAuth caller does not, because it can reach many. The names of an outer project (an agent's
 * job) are not kept for another one.
 */
function logContextOf({ projectId, organizationId }: ResolvedScope): LogContext {
  const { org_slug, project_path, ...outer } = currentLogContext();
  const other = Boolean(projectId) && projectId !== outer.project_id;
  return {
    ...outer,
    ...(!other && org_slug ? { org_slug } : {}),
    ...(!other && project_path ? { project_path } : {}),
    ...(projectId ? { project_id: projectId } : {}),
    ...(organizationId ? { org_id: organizationId } : {}),
  };
}

/** The args as telemetry records them. */
function withoutSecrets(
  args: Record<string, unknown>,
  secretParams: readonly string[] = [],
): Record<string, unknown> {
  const held = secretParams.filter((name) => args[name] !== undefined);
  return held.length === 0
    ? args
    : { ...args, ...Object.fromEntries(held.map((name) => [name, "[secret]"])) };
}
