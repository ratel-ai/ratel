import { and, desc, eq } from "drizzle-orm";
import { z } from "zod";
import {
  DECIDE_OUTCOMES,
  type DecideInput,
  type DecideResult,
  decideFixRequest,
  MAX_INPUT_LENGTH,
} from "@/lib/agents/fix-requests/decide";
import { loadFixFacts, stateOf } from "@/lib/agents/fix-requests/inputs";
import { fixRequests } from "@/lib/agents/fix-requests/schema";
import type { FixStage } from "@/lib/agents/fix-requests/stage";
import { type FixRequestView, requestView } from "@/lib/agents/fix-requests/view";
import { liveDecideDeps } from "@/lib/agents/fix-requests/wiring";
import { isProjectBound, type McpAuthContext } from "@/lib/mcp/auth";
import { invalidParams, McpOperationError, notFound } from "@/lib/mcp/errors";
import { projectScoped, uuidParam } from "@/lib/mcp/operations/params";
import { enabledForCaller } from "@/lib/mcp/operations/session-issue-tools";
import { defineOperation, type McpOperation, type OperationContext } from "@/lib/mcp/registry";
import { capRows, limitParam, TruncationTracker } from "@/lib/mcp/serialize";
import { getDb } from "@/lib/platform/db/client";
import type { FeatureFlagDeps } from "@/lib/platform/experimental-features";
import { trackServerEvent } from "@/lib/platform/telemetry";
import { FIX_REQUESTS_FLAG, fixRequestsEnabled } from "@/lib/views/fix-requests/gate";
import { queueFixRequestsReconcile } from "@/lib/views/fix-requests/queue";

/**
 * The requests of fixes to a person as tools (RTL-2302, `fixRequests`): read a fix's open request
 * and its decision history, and decide one. `decide_fix_request` is the call of a fix's card too,
 * so a card's accept, the fix's panel and an agent all go through `decideFixRequest`.
 */

export type FixRequestOperationDeps = {
  enabled(projectId: string, organizationId: string | null): Promise<boolean>;
  list(
    projectId: string,
    filter: { fixId?: string; status: "open" | "all"; limit: number },
  ): Promise<FixRequestView[]>;
  decide(input: DecideInput): Promise<DecideResult>;
  afterDecision(projectId: string): Promise<void>;
  /** The fix's stage as it reads now; null when it cannot be read. */
  stageOf(projectId: string, fixId: string): Promise<FixStage | null>;
};

/** What the stage after a decision means, for the stages that a decision leads to. */
const HINT_AFTER: Partial<Record<FixStage, string>> = {
  handed_off:
    "The fix is handed off to your coding agent. Its stage is handed_off until mark_fix_shipped records the release; then it is shipped and measured.",
  applying:
    "The fix is approved. Its stage is applying until mark_fix_shipped records the release.",
};
const HINT_OTHER = "get_fix shows the fix's stage and what it needs now.";

const fixIdParam = z.string().min(1).max(300).describe("The fix id, as list_fixes returns it.");

export const liveFixRequestDeps: FixRequestOperationDeps = {
  enabled: (projectId, organizationId) =>
    fixRequestsEnabled({ projectId, ...(organizationId ? { organizationId } : {}) }),
  async list(projectId, { fixId, status, limit }) {
    const rows = await getDb()
      .select()
      .from(fixRequests)
      .where(
        and(
          eq(fixRequests.projectId, projectId),
          fixId ? eq(fixRequests.fixId, fixId) : undefined,
          status === "open" ? eq(fixRequests.status, "open") : undefined,
        ),
      )
      .orderBy(desc(fixRequests.createdAt))
      .limit(limit + 1);
    return rows.map(requestView);
  },
  decide: (input) => decideFixRequest(input, liveDecideDeps()),
  afterDecision: (projectId) => queueFixRequestsReconcile(projectId),
  async stageOf(projectId, fixId) {
    return stateOf({ id: fixId, aliases: [] }, await loadFixFacts(projectId)).stage;
  },
};

/** Whether the fix request tools exist for this caller: `fixRequests` of its organization. */
export function fixRequestsForCaller(
  auth: McpAuthContext,
  deps: Partial<FeatureFlagDeps> = {},
): Promise<boolean> {
  return enabledForCaller(FIX_REQUESTS_FLAG, auth, deps);
}

export function fixRequestOperations(
  deps: FixRequestOperationDeps = liveFixRequestDeps,
): McpOperation[] {
  return [
    defineOperation({
      id: "list_fix_requests",
      domain: "improvement",
      title: "List fix requests",
      description:
        "List what fixes ask of a person: each request (approve a ready fix that Ratel applies, hand a ready fix to your coding agent, or give input to a blocked one) with its question, evidence, status and decision. Pass fixId for one fix's open request and decision history. Call decide_fix_request to answer one.",
      keywords: ["fix requests", "needs you", "approve fix", "pending decisions"],
      scope: "project",
      mutates: false,
      contentAccess: "required",
      params: z.object({
        ...projectScoped,
        fixId: fixIdParam.optional(),
        status: z.enum(["open", "all"]).default("open"),
        limit: limitParam,
      }),
      async execute(ctx, params) {
        await requireEnabled(deps, ctx);
        const tracker = new TruncationTracker();
        const rows = await deps.list(ctx.projectId, {
          ...(params.fixId ? { fixId: params.fixId } : {}),
          status: params.status,
          limit: params.limit,
        });
        const requests = tracker.take(capRows(rows, params.limit));
        return {
          data: { count: requests.length, requests },
          truncated: tracker.value,
          hint:
            requests.length === 0
              ? "No request waits. A fix asks a person only when it is ready to approve or blocked."
              : "decide_fix_request answers an open request; get_fix reads the fix itself.",
        };
      },
    }),
    defineOperation({
      id: "decide_fix_request",
      domain: "writes",
      title: "Decide a fix request",
      description:
        "Answer a fix's open request: approve or reject (approve), handed_off once you gave the fix's prompt to a coding agent (handoff), or input_given with input or rejected (input). The first decision wins; a fix that changed answers conflict. Resolves the request's card too. A tested Catalog prompt edit is approved and published in one act (Approve & publish): pass publish: true, and its tested candidate becomes the next live version and the release is recorded; without it the approval is refused, and a publish that fails decides nothing. Any other approval ships nothing: mark_fix_shipped records the release.",
      keywords: ["approve fix", "reject fix", "decide fix request", "give input"],
      scope: "project",
      mutates: true,
      contentAccess: "required",
      params: z.object({
        ...projectScoped,
        requestId: uuidParam().describe("The request id, from list_fix_requests or the card."),
        outcome: z.enum(DECIDE_OUTCOMES as [string, ...string[]]),
        input: z
          .string()
          .max(MAX_INPUT_LENGTH)
          .optional()
          .describe("What you give to an input request."),
        expectedKey: z
          .string()
          .min(1)
          .max(64)
          .optional()
          .describe("The fixKey you read; another key now answers conflict."),
        publish: z
          .boolean()
          .optional()
          .describe(
            "true: Approve & publish a tested Catalog prompt edit (its candidate goes live). Refused on any other request.",
          ),
      }),
      async execute(ctx, params) {
        await requireEnabled(deps, ctx);
        const result = await deps.decide({
          projectId: ctx.projectId,
          requestId: params.requestId,
          outcome: params.outcome as DecideInput["outcome"],
          ...(params.input !== undefined ? { input: params.input } : {}),
          ...(params.expectedKey ? { expectedKey: params.expectedKey } : {}),
          ...(params.publish !== undefined ? { publish: params.publish } : {}),
          actor: actorOf(ctx.auth, ctx.projectId),
          via: "mcp",
        });
        if (!result.ok) {
          // A moved fix: the next reconcile closes the request and opens one if it still needs a person.
          if (result.error === "stale") await deps.afterDecision(ctx.projectId);
          throw errorOf(result);
        }
        await deps.afterDecision(ctx.projectId);
        await trackServerEvent("fix_request_decided", eventActor(ctx), {
          object_action: "fix_request_decided",
          outcome: result.request.outcome,
          decision: result.request.decision,
          surface: "mcp",
        });
        // The stage as it reads now: a hand-off is handed_off (Ratel applies nothing), an approval
        // applying. A failed read costs the stage only: the decision is made.
        const stage = await deps.stageOf(ctx.projectId, result.request.fixId).catch(() => null);
        const { published } = result;
        return {
          data: {
            request: requestView(result.request),
            ...(stage ? { stage } : {}),
            ...(published ? { published } : {}),
          },
          hint: published
            ? `Published as ${published.promptName} v${published.version}; the release is recorded. publish_prompt with the version it replaced restores it.`
            : ((stage ? HINT_AFTER[stage] : undefined) ?? HINT_OTHER),
        };
      },
    }),
  ];
}

async function requireEnabled(deps: FixRequestOperationDeps, ctx: OperationContext) {
  if (!(await deps.enabled(ctx.projectId, ctx.organizationId))) {
    throw new McpOperationError(
      "forbidden",
      "Fix requests are not on for this project (fixRequests).",
      {
        reason: "fix_requests_off",
      },
    );
  }
}

/** Who decides: the Project Agent runs a card's call in the name of the member who accepted it. */
function actorOf(auth: McpAuthContext, projectId: string): DecideInput["actor"] {
  if (auth.kind === "project-agent") return { id: "project-agent", name: null, projectAgent: true };
  if (isProjectBound(auth)) return { id: `project:${projectId}`, name: "API key" };
  return { id: auth.externalUserId, name: null };
}

function eventActor(ctx: OperationContext) {
  const orgId = ctx.organizationId ? { orgId: ctx.organizationId } : {};
  return isProjectBound(ctx.auth)
    ? { projectId: ctx.projectId, ...orgId }
    : { externalId: ctx.auth.externalUserId, projectId: ctx.projectId, ...orgId };
}

function errorOf(result: Extract<DecideResult, { ok: false }>): McpOperationError {
  switch (result.error) {
    case "not_found":
      return notFound("fix request");
    case "invalid":
      return invalidParams(result.message);
    case "forbidden":
      return new McpOperationError("forbidden", result.message);
    case "conflict":
    case "stale":
      return new McpOperationError("conflict", result.message, { reason: result.error });
  }
}
