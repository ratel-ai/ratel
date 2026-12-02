import type { McpAuthContext, McpOrganization } from "@/lib/mcp/auth";
import { apiKeyScopeRefusal } from "@/lib/mcp/dispatch";
import { McpOperationError } from "@/lib/mcp/errors";
import type { Registry } from "@/lib/mcp/registry";
import { getLogger } from "@/lib/platform/logger";
import type { Card } from "./types";

/**
 * The approver needs the right (plan decision approver-needs-the-right). An accepted card runs its
 * call as the Project Agent, so before the card leaves `open` the approver must be able to make
 * the same call directly: the API key scopes, and the operation's own rule (`authorize`, such as
 * "only an admin disables a system routine"). Every surface's accept (console, MCP, Slack) passes
 * through `actOnAgentCard`, which asks here; each surface only says who the approver is.
 */

/** What the approver may do in the card's organization, as their surface knows it. */
export type ApproverRights =
  /** A signed-in member, with their current role in the card's organization. */
  | { kind: "member"; role: string }
  /** A project API key, with its scopes. */
  | { kind: "api-key"; scopes: readonly string[] };

export interface ApproverCheckDeps {
  /** The Project Agent's operations: the ones a card may hold. */
  registry: Registry;
  /** The card's organization. */
  organization: McpOrganization | null;
}

const NOT_A_MEMBER = "you are not a member of this organization.";

/** A call that an approver lets the Project Agent make: a card's, or an inline approval's. */
export type ApprovedCall = Pick<Card, "projectId" | "organizationId" | "action">;

/**
 * Why the approver may not accept this card, or null when they may. The words start with
 * "You cannot accept this card:" and name the missing right.
 */
export async function approverRefusal(
  card: ApprovedCall,
  approver: ApproverRights | null,
  deps: ApproverCheckDeps,
  /** The words' start: a card's by default. */
  prefix = "You cannot accept this card:",
): Promise<string | null> {
  if (!card.action) return null;
  const refused = (why: string) => `${prefix} ${why}`;
  if (!approver) return refused(NOT_A_MEMBER);
  const operation = deps.registry.get(card.action.operationId);
  if (!operation) {
    return refused(`${card.action.operationId} is not available in this project now.`);
  }
  const auth = approverAuth(card, approver, deps.organization);
  const missingScope = apiKeyScopeRefusal(auth, operation);
  if (missingScope) return refused(missingScope.message);
  const params = operation.params.safeParse(card.action.params ?? {});
  // Invalid params fail at apply, as a direct call would: not a matter of rights.
  if (!params.success || !operation.authorize) return null;
  try {
    await operation.authorize(
      {
        auth,
        projectId: card.projectId,
        organizationId: card.organizationId,
        logger: getLogger("agents/cards"),
      },
      params.data,
    );
    return null;
  } catch (error) {
    if (error instanceof McpOperationError) return refused(error.message);
    throw error;
  }
}

/** The approver as a direct caller of the card's operation would be. */
function approverAuth(
  card: ApprovedCall,
  approver: ApproverRights,
  organization: McpOrganization | null,
): McpAuthContext {
  const org = organization ?? { id: card.organizationId, slug: "", effectivePlan: "" };
  if (approver.kind === "api-key") {
    return {
      kind: "api-key",
      projectId: card.projectId,
      apiKeyId: "approver",
      scopes: approver.scopes,
      organization: org,
    };
  }
  return {
    kind: "oauth",
    externalUserId: "approver",
    userId: "approver",
    memberships: [{ organizationId: card.organizationId, role: approver.role, organization: org }],
  };
}
