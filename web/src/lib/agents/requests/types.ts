/**
 * Agent-to-agent requests as the code sees them (spec 3.3), independent of the table.
 */

export type AgentKind = "user" | "project";

/** `ask`: a User Agent asks a Project Agent. `notify`: a Project Agent asks a user's agent to tell its user. */
export type RequestIntent = "ask" | "notify";

/**
 * `pending` until the target answers (`answered`), its user got the message (`delivered`), or the
 * target's run ended without an answer (`failed`). A refused request is never stored: the refusal
 * is the sender's tool result, in its thread.
 */
export type RequestStatus = "pending" | "answered" | "delivered" | "failed";

/** The agent that sends a request, and who it acts for. */
export type RequestSender =
  | {
      agent: "user";
      /** The User Agent's user: always the acting person. */
      userId: string;
      /** How the target's thread shows the sender. */
      name: string;
      /** The organizations that user belongs to: the only ones the request may reach. */
      organizationIds: readonly string[];
    }
  | {
      agent: "project";
      projectId: string;
      /** How the target's thread shows the sender. */
      name: string;
      organizationId: string;
      /** The member whose message started the run, or null for the agent's own work. */
      actingUserId: string | null;
    };

export type AgentRequest = {
  id: string;
  senderAgent: AgentKind;
  senderKey: string;
  targetAgent: AgentKind;
  targetProjectId: string | null;
  targetUserId: string | null;
  organizationId: string;
  actingUserId: string | null;
  intent: RequestIntent;
  text: string;
  originThreadId: string;
  targetThreadId: string | null;
  hop: number;
  status: RequestStatus;
  answer: string | null;
  error: string | null;
  createdAt: Date;
  completedAt: Date | null;
};

/** The sending agent's key: one rate limit per agent. */
export function senderKey(sender: RequestSender): string {
  return sender.agent === "user" ? `user:${sender.userId}` : `project:${sender.projectId}`;
}

export function actingUserOf(sender: RequestSender): string | null {
  return sender.agent === "user" ? sender.userId : sender.actingUserId;
}
