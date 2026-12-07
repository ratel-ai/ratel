import type { McpAuthContext, McpOrganization } from "@/lib/mcp/auth";

/**
 * Who a User Agent acts for (spec 3.2, D13): one user, with their own memberships. Its MCP
 * identity is the `oauth` kind with exactly those memberships, so every tool call is checked as
 * that user's own call: it can never do more than the user.
 */

export type UserAgentMembership = {
  organizationId: string;
  role: string;
  organization: McpOrganization;
};

export type UserAgentIdentity = {
  /** The person's external id: the agents key people on it (threads, requests, Slack links). */
  userId: string;
  /** The identity provider's id: the flags' actor. */
  externalUserId: string;
  /** How other agents' threads show the User Agent. */
  name: string;
  /** The organizations with the agents on, of those the user belongs to. */
  memberships: readonly UserAgentMembership[];
};

export function userAgentAuth(identity: UserAgentIdentity): McpAuthContext {
  return {
    kind: "oauth",
    externalUserId: identity.externalUserId,
    userId: identity.userId,
    memberships: identity.memberships,
  };
}

/**
 * The memberships a run of this thread reaches: the thread's one organization when it has one (a
 * Slack DM's), every one of them otherwise.
 */
export function withinReach<M extends { organizationId: string }>(
  memberships: readonly M[],
  thread: { reachOrganizationId: string | null },
): M[] {
  return thread.reachOrganizationId
    ? memberships.filter((membership) => membership.organizationId === thread.reachOrganizationId)
    : [...memberships];
}

export function organizationIdsOf(identity: UserAgentIdentity): string[] {
  return identity.memberships.map((membership) => membership.organizationId);
}

/** How a project agent's thread shows a user's agent. */
export function userAgentName(person: string): string {
  return `${person}'s agent`;
}
