import { type ApproverLookup, approverCheck } from "@/lib/agents/cards/wiring";
import { type AgentAccessDeps, authorizeAgent } from "@/lib/agents/threads/actions";
import { trackServerEvent } from "@/lib/platform/telemetry";
import { fixRequestsEnabled } from "@/lib/views/fix-requests/gate";
import { queueFixRequestsReconcile } from "@/lib/views/fix-requests/queue";
import {
  DECIDE_OUTCOMES,
  type DecideDeps,
  type DecideOutcome,
  decideFixRequest,
  type PublishedVersion,
} from "./decide";
import { type FixRequestView, requestView } from "./view";
import { liveDecideDeps } from "./wiring";

/**
 * What a member does with a fix's request on Improvements (RTL-2302): approve, reject or give
 * input, on the fix's panel. A tested Catalog prompt edit is approved and published in one act
 * ("Approve & publish", `publish: true`): the result names the version it made live. The same decision as `decide_fix_request` and the card's accept
 * (`decide.ts`). The member needs write access to the project (no support session) and the right
 * to make the call `decide_fix_request`, as a card's accept asks (`cards/rights.ts`).
 */

export interface FixRequestActionDeps extends AgentAccessDeps {
  approver: ApproverLookup;
  enabled?(subject: { projectId: string; organizationId: string; actor: string }): Promise<boolean>;
  /** The decision's deps, with the member's refusal; the database by default. */
  decideDeps?(refusal: DecideDeps["refusal"]): DecideDeps;
  afterDecision?(projectId: string): Promise<void>;
}

export type FixRequestActionResult =
  | { ok: true; request: FixRequestView; published?: PublishedVersion }
  | { ok: false; error: string; reason?: "conflict" | "stale" };

const INVALID = { ok: false, error: "The request is invalid." } as const;

export async function decideFixRequestAsMember(
  raw: unknown,
  deps: FixRequestActionDeps,
): Promise<FixRequestActionResult> {
  const input = typeof raw === "object" && raw !== null ? (raw as Record<string, unknown>) : {};
  const access = await authorizeAgent(input.projectId, deps, { write: true });
  if (!access.ok) return access;
  const { subject } = access;
  const enabled = deps.enabled ?? ((who) => fixRequestsEnabled(who));
  if (!(await enabled(subject))) return { ok: false, error: "Fix requests are not on here." };
  const outcome = DECIDE_OUTCOMES.find((entry) => entry === input.outcome);
  if (typeof input.requestId !== "string" || !outcome) return INVALID;

  const check = approverCheck(deps.approver, "You cannot decide this request:");
  const refusal: DecideDeps["refusal"] = (request) =>
    check(
      {
        projectId: subject.projectId,
        organizationId: subject.organizationId,
        action: {
          operationId: "decide_fix_request",
          params: {
            requestId: request.id,
            outcome,
            ...(input.publish === true ? { publish: true } : {}),
          },
        },
      },
      subject,
    );
  const result = await decideFixRequest(
    {
      projectId: subject.projectId,
      requestId: input.requestId,
      outcome: outcome as DecideOutcome,
      ...(typeof input.input === "string" ? { input: input.input } : {}),
      ...(typeof input.expectedKey === "string" ? { expectedKey: input.expectedKey } : {}),
      ...(typeof input.publish === "boolean" ? { publish: input.publish } : {}),
      actor: { id: subject.actor, name: subject.name },
      via: "ui",
    },
    (deps.decideDeps ?? liveDecideDeps)(refusal),
  );
  if (!result.ok) {
    // A moved fix: the next reconcile closes the request and opens one on the fix as it is now.
    if (result.error === "stale")
      await (deps.afterDecision ?? queueFixRequestsReconcile)(subject.projectId);
    return result.error === "conflict" || result.error === "stale"
      ? { ok: false, error: result.message, reason: result.error }
      : { ok: false, error: result.message };
  }
  await (deps.afterDecision ?? queueFixRequestsReconcile)(subject.projectId);
  await trackServerEvent(
    "fix_request_decided",
    { externalId: subject.actor, orgId: subject.organizationId, projectId: subject.projectId },
    {
      object_action: "fix_request_decided",
      outcome: result.request.outcome,
      decision: result.request.decision,
      published: result.published !== undefined,
      surface: "fixes",
    },
  );
  return {
    ok: true,
    request: requestView(result.request),
    ...(result.published ? { published: result.published } : {}),
  };
}
