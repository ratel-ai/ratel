import type { JSONRPCMessage } from "@modelcontextprotocol/sdk/types.js";
import { reservedKeyProblem } from "@/lib/contracts/json-text";
import type { McpAppCatalog } from "@/lib/mcp/apps/catalog";
import { clientViews, viewSessionId } from "@/lib/mcp/apps/client-views";
import { type McpAppsFlagOptions, mcpAppsEnabled } from "@/lib/mcp/apps/flag";
import { mcpAppCatalog } from "@/lib/mcp/apps/load";
import {
  authDistinctId,
  authenticateMcpRequest,
  authOrganizationId,
  isProjectBound,
  type McpAuthContext,
} from "@/lib/mcp/auth";
import { type McpErrorCode, McpOperationError } from "@/lib/mcp/errors";
import { mcpLaunchAccess } from "@/lib/mcp/launch-access";
import { buildRequestRegistry } from "@/lib/mcp/operations";
import { agentConfigForCaller } from "@/lib/mcp/operations/agent-config";
import { evalsForCaller } from "@/lib/mcp/operations/evals";
import { loopReadOperations, loopWriteOperations } from "@/lib/mcp/operations/loop";
import {
  loopEvalSetReadOperations,
  loopEvalSetWriteOperations,
} from "@/lib/mcp/operations/loop/eval-sets";
import { loopTaskReadOperations, loopTaskWriteOperations } from "@/lib/mcp/operations/loop/tasks";
import { onboardingForCaller } from "@/lib/mcp/operations/onboarding";
import { overviewSetupForCaller } from "@/lib/mcp/operations/overview-setup";
import { agentsForCaller } from "@/lib/mcp/operations/project-agent";
import { repositoriesForCaller } from "@/lib/mcp/operations/repositories";
import { describeCaller } from "@/lib/mcp/operations/scope";
import {
  type SessionIssueTools,
  sessionIssueToolsForCaller,
} from "@/lib/mcp/operations/session-issue-tools";
import { mcpOrigin, mcpResourceMetadataUrl } from "@/lib/mcp/public-origin";
import { createRatelMcpServer } from "@/lib/mcp/server";
import { toolStage } from "@/lib/mcp/stages";
import { SingleMessageTransport } from "@/lib/mcp/transport";
import { APP_NAME } from "@/lib/platform/app-config";
import { clientAddress } from "@/lib/platform/http/client-address";
import { readBodyWithCap } from "@/lib/platform/http/read-body-with-cap";
import { currentLogContext, getLogger, setLogContext } from "@/lib/platform/logger";
import { productSlug } from "@/lib/platform/product-name";
import { getProjectById } from "@/lib/platform/projects/queries";
import { createTokenBucketRateLimiter } from "@/lib/platform/rate-limit";
import { setRequestLogContext } from "@/lib/platform/request-log";
import { reportServerException, trackServerEvent } from "@/lib/platform/telemetry";

const logger = getLogger("mcp");

/**
 * One MCP POST is one tool call, so this is generous for an agent loop while
 * still capping a retry storm.
 *
 * Every bucket in this file is process-local, and the service autoscales to
 * three tasks in production behind an ALB with no session affinity. The real
 * ceiling a caller can reach is therefore this number times the running task
 * count, not this number: treat these as a backstop against a runaway client,
 * never as a quota anyone is owed or held to. Making them exact would mean a
 * shared store on the hot path of every request, which costs more than the
 * imprecision does.
 */
const PER_KEY_LIMIT = { limitPerMinute: 60, burst: 120 };
const GLOBAL_LIMIT = { limitPerMinute: 600, burst: 900 };

/**
 * The share of one tenant. A project may hold many keys and an organization many projects, so
 * a limit for each key alone does not bound what one tenant takes of the process-wide limit.
 * All the keys of one project share the project's limit, and all the projects of one
 * organization share the organization's: at most half of the process-wide limit, so one
 * organization at its limit leaves the other half to the other callers.
 *
 * A browser sign-in is one person, held by the limit of the credential, and it shares the
 * limit of its organization when it belongs to exactly one.
 */
const PER_PROJECT_LIMIT = { limitPerMinute: 180, burst: 300 };
const PER_ORGANIZATION_LIMIT = { limitPerMinute: 300, burst: 450 };

/**
 * Failed credentials, budgeted per client address.
 *
 * Authentication is the first thing a request touches, and until now it ran
 * unmetered: the buckets above key on a credential, and a request that fails to
 * authenticate has no credential to key on. So the work of *rejecting* an
 * anonymous caller was free to that caller and not to us. An `rtl_` guess costs
 * a database lookup; anything else is treated as a Clerk token and costs an
 * outbound call to Clerk, against a third-party rate limit we do not control.
 * Either one was reachable by anyone on the internet, at any rate, with no
 * credential at all.
 *
 * Only failures are charged, so an address shared behind NAT is never penalised
 * for the volume of its legitimate traffic. A genuinely expired key costs a
 * handful of attempts while the client notices and re-authenticates, which this
 * leaves ample room for.
 */
const CREDENTIAL_FAILURE_LIMIT = { limitPerMinute: 20, burst: 40 };

/** Requests are JSON-RPC envelopes, not payloads. 256 KiB is already generous. */
const MAX_BODY_BYTES = 256 * 1024;

let loopToolIds: ReadonlySet<string> | null = null;

/** Whether a tool is one of the improvement-loop tools (RC-43), for the logs. */
export function isLoopTool(operationId: string): boolean {
  loopToolIds ??= new Set(
    [
      ...loopReadOperations(),
      ...loopWriteOperations(),
      ...loopTaskReadOperations(),
      ...loopTaskWriteOperations(),
      ...loopEvalSetReadOperations(),
      ...loopEvalSetWriteOperations(),
    ].map((operation) => operation.id),
  );
  return loopToolIds.has(operationId);
}

/** A stateless server has no reason to accept a batch large enough to amplify. */
const MAX_BATCH = 5;

export interface McpRouteDeps {
  authenticate: typeof authenticateMcpRequest;
  /** Charged only when a credential is rejected. See CREDENTIAL_FAILURE_LIMIT. */
  credentialLimiter: ReturnType<typeof createTokenBucketRateLimiter>;
  perKeyLimiter: ReturnType<typeof createTokenBucketRateLimiter>;
  /** All the keys of one project together. See PER_PROJECT_LIMIT. */
  projectLimiter: ReturnType<typeof createTokenBucketRateLimiter>;
  /** All the callers of one organization together. */
  organizationLimiter: ReturnType<typeof createTokenBucketRateLimiter>;
  globalLimiter: ReturnType<typeof createTokenBucketRateLimiter>;
  trackServerEvent: typeof trackServerEvent;
  /**
   * Whether the caller may use the app at all, as the console decides it. Without it the request
   * is refused with 403.
   */
  launchAccess?: (auth: McpAuthContext) => Promise<boolean>;
  /**
   * `mcpApps`, for this caller as for every other: whether to publish the ui:// views.
   * `options.initialize` on the initialize of a client that shows views (upstream waits longer there; the switch has no wait).
   */
  mcpApps?: (auth: McpAuthContext, options?: McpAppsFlagOptions) => Promise<boolean>;
  /** `evals`, for this caller: whether the Ratel sandbox tools and the eval tools exist. */
  evals?: (auth: McpAuthContext) => Promise<boolean>;
  /** `githubRepositories`, for this caller: whether the linked repository tools exist. */
  repositories?: (auth: McpAuthContext) => Promise<boolean>;
  /** `agents`, for this caller: whether the project agent's tools exist. */
  agents?: (auth: McpAuthContext) => Promise<boolean>;
  /** `agentConfig`, for this caller: whether the prompt and model tools exist. */
  agentConfig?: (auth: McpAuthContext) => Promise<boolean>;
  /** `onboardingFlow`, for this caller: whether the onboarding tools exist. */
  onboarding?: (auth: McpAuthContext) => Promise<boolean>;
  /** `overviewSetup`, for this caller: whether the Overview setup tools exist. */
  overviewSetup?: (auth: McpAuthContext) => Promise<boolean>;
  /** `healthSessionIssues`, `issueArchive` and `sessionIssueAgent`, for this caller: which session issue tools exist. */
  sessionIssueTools?: (auth: McpAuthContext) => Promise<SessionIssueTools>;
  /** The built views, checked against the registry (lib/mcp/apps/load.ts). */
  appCatalog?: () => McpAppCatalog;
  now?: () => number;
}

export const defaultRouteDeps: McpRouteDeps = {
  authenticate: authenticateMcpRequest,
  credentialLimiter: createTokenBucketRateLimiter(CREDENTIAL_FAILURE_LIMIT),
  perKeyLimiter: createTokenBucketRateLimiter(PER_KEY_LIMIT),
  projectLimiter: createTokenBucketRateLimiter(PER_PROJECT_LIMIT),
  organizationLimiter: createTokenBucketRateLimiter(PER_ORGANIZATION_LIMIT),
  globalLimiter: createTokenBucketRateLimiter(GLOBAL_LIMIT),
  trackServerEvent,
  launchAccess: mcpLaunchAccess,
  // One switch for the deployment (mcpApps): nothing in the options changes it.
  mcpApps: (auth) => mcpAppsEnabled(auth),
  appCatalog: mcpAppCatalog,
};

/**
 * Record a refusal that happens before dispatch.
 *
 * Operation-level outcomes already emit `mcp_operation_denied` from dispatch,
 * but a request turned away at the door never reached dispatch and so counted
 * nowhere. That is the half of the picture rollout actually needs: a dashboard
 * that shows only the denials of callers who got in cannot tell you that an
 * organization is hammering a surface it has not been given, or that a client
 * is stuck in a retry loop. `stage` separates the two so they can be read
 * apart.
 */
function trackTransportDenial(
  deps: McpRouteDeps,
  auth: McpAuthContext,
  code: McpErrorCode,
  properties: Record<string, unknown> = {},
): void {
  const fields = { outcome: code, stage: "transport", ...properties };
  logger.warn(fields, "mcp request denied before dispatch");
  void deps.trackServerEvent(
    "mcp_operation_denied",
    isProjectBound(auth) ? { projectId: auth.projectId } : { distinctId: auth.externalUserId },
    fields,
  );
}

function errorResponse(error: McpOperationError, status: number, request?: Request): Response {
  const body = error.toBody();
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (body.retryAfterSeconds !== undefined) {
    headers["retry-after"] = String(body.retryAfterSeconds);
  }
  if (error.code === "unauthorized" && request) {
    // The link that turns a 401 into a browser consent screen. It has to point
    // at the origin the client actually used, or discovery walks off this
    // server and the client stalls with no browser ever opening.
    headers["www-authenticate"] =
      `Bearer realm="${productSlug()}", resource_metadata="${mcpResourceMetadataUrl(request)}"`;
  }
  return new Response(JSON.stringify(body), { status, headers });
}

const STATUS_BY_CODE: Partial<Record<McpOperationError["code"], number>> = {
  unauthorized: 401,
  forbidden: 403,
  rate_limited: 429,
  unavailable: 503,
  not_found: 404,
};

export function createMcpRouteHandler(deps: McpRouteDeps = defaultRouteDeps) {
  return async function handleMcpRequest(request: Request): Promise<Response> {
    // Checked before authentication runs, because authentication is the cost
    // being protected. Charged after, and only on failure, so the budget tracks
    // wrong credentials rather than traffic.
    const address = clientAddress(request);
    const credentialKey = `mcp:auth:${address}`;
    const credentialBudget = deps.credentialLimiter.peek(credentialKey);
    if (!credentialBudget.allowed) {
      logger.warn(
        {
          outcome: "rate_limited",
          stage: "transport",
          scope: "credential_attempts",
          client_address: address,
          retry_after_seconds: credentialBudget.retryAfterSeconds,
        },
        "mcp credential attempts rate limited",
      );
      return errorResponse(
        new McpOperationError(
          "rate_limited",
          "Too many failed authentication attempts from this address. Wait before retrying.",
          { retryAfterSeconds: credentialBudget.retryAfterSeconds },
        ),
        429,
        request,
      );
    }

    // Authentication decides, it does not throw. A credential problem is the
    // most ordinary thing that happens here, and a 500 tells a client nothing
    // it can act on: it will not re-authenticate, because a server error is not
    // its fault. Anything unexpected in this path is logged and reported as
    // unauthorized so the client does the one useful thing available to it.
    let auth: Awaited<ReturnType<typeof deps.authenticate>>;
    try {
      auth = await deps.authenticate(request);
    } catch (error) {
      // Charged like any other rejection: an input that reliably throws would
      // otherwise be the cheapest way to keep this path running unmetered.
      deps.credentialLimiter.consume(credentialKey);
      logger.error(
        { err: error, client_address: address },
        "mcp authentication failed unexpectedly",
      );
      return errorResponse(
        new McpOperationError(
          "unauthorized",
          "Could not verify the credential. Re-authenticate with your MCP client.",
        ),
        401,
        request,
      );
    }
    if (!auth.ok) {
      // Charged for a bad credential, not for our own unavailability. An
      // unconfigured database is refused before any lookup happens, so it costs
      // the caller nothing and must not spend their budget: doing so would
      // replace a message that explains the outage with one that blames them.
      if (auth.error.code === "unauthorized") {
        deps.credentialLimiter.consume(credentialKey);
      }
      // No typed event here on purpose: this is the one path an anonymous
      // caller can reach at will, and emitting an analytics event per attempt
      // would hand them an amplifier pointed at our own pipeline. The
      // structured log is enough to see a burst in CloudWatch.
      logger.warn(
        { outcome: auth.error.code, stage: "transport", client_address: address },
        "mcp credential rejected",
      );
      return errorResponse(auth.error, STATUS_BY_CODE[auth.error.code] ?? 400, request);
    }

    const distinctId = authDistinctId(auth.auth);
    const organizationId = authOrganizationId(auth.auth);
    setRequestLogContext(request, {
      ...(auth.auth.kind === "api-key" ? { project_id: auth.auth.projectId } : {}),
      ...(organizationId ? { org_id: organizationId } : {}),
      distinct_id: distinctId,
    });

    // From the narrowest limit to the widest: a request that a narrower limit refuses takes
    // nothing from a wider one, so a tenant at its limit does not use up the others' share.
    for (const [limiter, key, scope] of rateLimitsFor(auth.auth, deps)) {
      const decision = limiter.consume(key);
      if (!decision.allowed) {
        trackTransportDenial(deps, auth.auth, "rate_limited", {
          scope,
          retry_after_seconds: decision.retryAfterSeconds,
        });
        return errorResponse(
          new McpOperationError("rate_limited", "Too many requests. Slow down and retry.", {
            retryAfterSeconds: decision.retryAfterSeconds,
          }),
          429,
          request,
        );
      }
    }

    // The app's own allowlist: someone who cannot open the console cannot use
    // it through an agent either (RC-234).
    if (!(await (deps.launchAccess ?? mcpLaunchAccess)(auth.auth))) {
      trackTransportDenial(deps, auth.auth, "forbidden", { reason: "no_launch_access" });
      return errorResponse(
        new McpOperationError(
          "forbidden",
          `This account does not have access to ${APP_NAME} yet. Ask a teammate who has access to invite you from Members, then retry.`,
          { reason: "no_launch_access" },
        ),
        403,
        request,
      );
    }

    const body = await readBodyWithCap(request, MAX_BODY_BYTES);
    if (!body.ok) {
      trackTransportDenial(deps, auth.auth, "invalid_params", { reason: "body_too_large" });
      return errorResponse(
        new McpOperationError("invalid_params", "Request body too large."),
        413,
        request,
      );
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(new TextDecoder().decode(body.bytes));
    } catch {
      // A malformed envelope is a JSON-RPC parse error, which has a reserved
      // code and no request id to correlate against.
      return new Response(
        JSON.stringify({
          jsonrpc: "2.0",
          id: null,
          error: { code: -32700, message: "Parse error" },
        }),
        { status: 400, headers: { "content-type": "application/json" } },
      );
    }

    const messages = Array.isArray(parsed) ? parsed : [parsed];
    if (messages.length > MAX_BATCH) {
      trackTransportDenial(deps, auth.auth, "invalid_params", {
        reason: "batch_too_large",
        batch_size: messages.length,
      });
      return errorResponse(
        new McpOperationError("invalid_params", `Batches are limited to ${MAX_BATCH} messages.`),
        400,
        request,
      );
    }

    // The SDK parses the arguments with the tool's schema, which leaves the key `__proto__` out:
    // a filter under it would not apply. The raw request is checked before that parse.
    const reserved = reservedKeyProblem(messages);
    if (reserved) {
      trackTransportDenial(deps, auth.auth, "invalid_params", { reason: "reserved_key" });
      return errorResponse(new McpOperationError("invalid_params", reserved), 400, request);
    }

    // Views only with `mcpApps` on; whether this client shows them, only then.
    // What the client says of itself is read first: the initialize of one that shows
    // views is where its session id is issued.
    const client = clientViews(messages, request.headers.get("mcp-session-id"));
    const apps = await appsFor(auth.auth, deps, client.issueSession);
    const views = apps ? client : null;
    const responses = await runMessages(
      messages as JSONRPCMessage[],
      auth.auth,
      deps,
      viewConsoleOrigin(request),
      apps,
      views?.renders === true,
    );

    // Notifications produce nothing to return; the spec wants 202 with no body.
    if (responses.length === 0) return new Response(null, { status: 202 });

    return new Response(JSON.stringify(Array.isArray(parsed) ? responses : responses[0]), {
      status: 200,
      headers: {
        "content-type": "application/json",
        // A client that shows views gets an id saying so, and sends it back on every request (lib/mcp/apps/client-views.ts).
        ...(views?.issueSession ? { "mcp-session-id": viewSessionId() } : {}),
      },
    });
  };
}

/** The limits one request is charged to, the narrowest first, each with its key and its name. */
function rateLimitsFor(
  auth: McpAuthContext,
  deps: McpRouteDeps,
): Array<readonly [ReturnType<typeof createTokenBucketRateLimiter>, string, string]> {
  const organizationId = isProjectBound(auth)
    ? (auth.organization?.id ?? null)
    : auth.memberships.length === 1
      ? (auth.memberships[0]?.organizationId ?? null)
      : null;
  return [
    [
      deps.perKeyLimiter,
      auth.kind === "api-key" ? `mcp:${auth.apiKeyId}` : `mcp:${authDistinctId(auth)}`,
      "per_credential",
    ],
    ...(isProjectBound(auth)
      ? [[deps.projectLimiter, `mcp:project:${auth.projectId}`, "per_project"] as const]
      : []),
    ...(organizationId
      ? [[deps.organizationLimiter, `mcp:org:${organizationId}`, "per_organization"] as const]
      : []),
    [deps.globalLimiter, "mcp:global", "process_wide"],
  ];
}

/**
 * The views to publish for this caller, or undefined with `mcpApps`
 * off. A view build that fails its checks is logged and reported, and the
 * caller gets the server without views rather than no server.
 */
async function appsFor(
  auth: McpAuthContext,
  deps: McpRouteDeps,
  initialize: boolean,
): Promise<McpAppCatalog | undefined> {
  if (!deps.mcpApps || !(await deps.mcpApps(auth, initialize ? { initialize: true } : undefined)))
    return undefined;
  try {
    const catalog = (deps.appCatalog ?? mcpAppCatalog)();
    // No views built is no views: the server main serves, app-only tools absent too.
    return catalog.views.length > 0 ? catalog : undefined;
  } catch (error) {
    logger.error({ err: error }, "mcp app views failed to load");
    reportServerException(error, authDistinctId(auth), { component: "mcp_apps" });
    return undefined;
  }
}

/** resources/read is not a tool call, so dispatch does not see it: log it here. */
function logResourceReads(
  message: JSONRPCMessage,
  responses: readonly JSONRPCMessage[],
  durationMs: number,
): void {
  if (!("method" in message) || message.method !== "resources/read" || !("id" in message)) return;
  const uri = (message.params as { uri?: unknown } | undefined)?.uri;
  const reply = responses.find((response) => "id" in response && response.id === message.id);
  const error = reply && "error" in reply ? reply.error : undefined;
  const fields = {
    uri: typeof uri === "string" ? uri : null,
    outcome: error ? "error" : "ok",
    ...(error ? { error_code: error.code } : {}),
    duration_ms: durationMs,
  };
  if (error) logger.warn(fields, "mcp resource read refused");
  else logger.info(fields, "mcp resource read");
}

/**
 * The origin views link to: the one this request reached (mcpOrigin). A
 * deployment without APP_PUBLIC_URL has none to give, and the views fall back
 * to the hosted console (mcp-apps/shell/links.ts CONSOLE_ORIGIN) rather than
 * the request failing.
 */
function viewConsoleOrigin(request: Request): string | undefined {
  try {
    return mcpOrigin(request);
  } catch (cause) {
    logger.warn({ err: cause }, "mcp views fall back to the default console origin");
    return undefined;
  }
}

async function runMessages(
  messages: readonly JSONRPCMessage[],
  auth: McpAuthContext,
  deps: McpRouteDeps,
  /** This app's own origin: a view's "Open in Ratel" links go there. */
  consoleOrigin: string | undefined,
  /** The views to publish (`mcpApps`), or undefined. */
  apps: McpAppCatalog | undefined,
  /** The client shows views: the model is told the person already sees the data. */
  clientRendersViews: boolean,
): Promise<JSONRPCMessage[]> {
  const [evals, repositories, agents, agentConfig, onboarding, overviewSetup, sessionIssueTools] =
    await Promise.all([
      (deps.evals ?? evalsForCaller)(auth),
      (deps.repositories ?? repositoriesForCaller)(auth),
      (deps.agents ?? agentsForCaller)(auth),
      (deps.agentConfig ?? agentConfigForCaller)(auth),
      (deps.onboarding ?? ((caller) => onboardingForCaller(caller)))(auth),
      (deps.overviewSetup ?? overviewSetupForCaller)(auth),
      (deps.sessionIssueTools ?? sessionIssueToolsForCaller)(auth),
    ]);
  const registry = buildRequestRegistry({
    evals,
    repositories,
    agents,
    agentConfig,
    onboarding,
    overviewSetup,
    sessionIssues: sessionIssueTools.sessionIssues,
    issueArchive: sessionIssueTools.issueArchive,
  });
  const server = createRatelMcpServer({
    auth,
    registry,
    ...(apps ? { apps, clientRendersViews, ...(consoleOrigin ? { consoleOrigin } : {}) } : {}),
    describeCaller,
    projectOwner: async (projectId) => {
      const project = await getProjectById(projectId);
      return project ? { organizationId: project.organizationId } : null;
    },
    onOutcome: (outcome) => {
      const properties = {
        operation_id: outcome.operationId,
        outcome: outcome.code,
        duration_ms: outcome.durationMs,
        mutates: outcome.mutates,
        truncated: outcome.truncated,
      };
      // `loop` and `stage` tell the improvement-loop tools apart in the logs.
      logger.info(
        {
          ...properties,
          loop: isLoopTool(outcome.operationId),
          stage: toolStage(outcome.operationId),
        },
        "mcp operation executed",
      );
      // The request's `api_request` line names the tools it called.
      const called = currentLogContext().mcp_operation;
      setLogContext({
        mcp_operation: called ? `${called},${outcome.operationId}` : outcome.operationId,
      });
      const context = isProjectBound(auth)
        ? { projectId: auth.projectId }
        : { distinctId: auth.externalUserId };
      void deps.trackServerEvent(
        outcome.code === "ok" ? "mcp_operation_executed" : "mcp_operation_denied",
        context,
        properties,
      );
    },
  });

  const transport = new SingleMessageTransport();
  await server.connect(transport);
  try {
    const collected: JSONRPCMessage[] = [];
    for (const message of messages) {
      const started = Date.now();
      const responses = await transport.handle(message);
      logResourceReads(message, responses, Date.now() - started);
      collected.push(...responses);
    }
    return collected;
  } finally {
    await server.close();
  }
}

/** GET and DELETE exist in Streamable HTTP only for server-initiated streams and
 * session teardown. This server is stateless and serves neither. */
export function methodNotAllowed(): Response {
  return new Response(
    JSON.stringify({
      ok: false,
      error: "method_not_allowed",
      message:
        "This MCP endpoint is stateless: POST JSON-RPC messages. It does not open SSE streams or hold sessions.",
    }),
    { status: 405, headers: { "content-type": "application/json", allow: "POST" } },
  );
}
