import { z } from "zod";
import type { OrgRole } from "@/lib/contracts/session";
import { McpOperationError } from "@/lib/mcp/errors";
import { projectScoped } from "@/lib/mcp/operations/params";
import { defineOperation, type McpOperation, type OperationContext } from "@/lib/mcp/registry";
import {
  changeMemberRole,
  defaultMembersDeps,
  listMembers,
  type MembersCaller,
  type MembersDeps,
  type MembersRefusal,
  removeMember,
  revokeMemberInvite,
} from "@/lib/views/members/actions";

/**
 * The open-source edition's Members page as tools (ADR-0027, RTL-1999). Each calls the same action
 * as the console, with the same check: an organization admin who signed in, never a project key.
 * Creating an invite is console-only: its link is a secret. `assembleOperations` lists these in the
 * open-source edition only; the Cloud edition has its own.
 */

/** The caller as the actions see them: a signed-in person's role, or no person for a key. */
export function membersCaller(ctx: OperationContext): MembersCaller {
  if (ctx.auth.kind !== "oauth") return { role: null, accountId: null };
  const membership = ctx.auth.memberships.find((m) => m.organizationId === ctx.organizationId);
  const role: OrgRole | null =
    membership?.role === "admin" ? "admin" : membership ? "member" : null;
  return { role, accountId: ctx.auth.userId };
}

function refusal(result: MembersRefusal): McpOperationError {
  const code =
    result.error === "last_admin"
      ? "conflict"
      : result.error === "invalid"
        ? "invalid_params"
        : result.error;
  return new McpOperationError(code, result.message, { reason: result.error });
}

const memberId = z.string().uuid().describe("The member's id, as list_members returns it.");

export function memberOperations(deps: MembersDeps = defaultMembersDeps): McpOperation[] {
  return [
    defineOperation({
      id: "list_members",
      domain: "account",
      title: "Members",
      description:
        "Use this tool to list the people of the organization (name, email, admin or member) and the invite links that still work (their expiry, never the link). Organization admins only; a project API key is refused. An admin makes an invite link in the console, under Members.",
      keywords: ["members", "team", "people", "who has access", "invites", "admins"],
      scope: "organization",
      mutates: false,
      contentAccess: "none",
      params: z.object({ ...projectScoped }),
      async execute(ctx) {
        const result = await listMembers(membersCaller(ctx), deps);
        if (!result.ok) throw refusal(result);
        const admins = result.members.filter((m) => m.role === "admin").length;
        return {
          data: { members: result.members, invites: result.invites },
          hint: `${result.members.length} people, ${admins} admin${admins === 1 ? "" : "s"}; ${result.invites.length} open invite link${result.invites.length === 1 ? "" : "s"}.`,
        };
      },
    }),
    defineOperation({
      id: "change_member_role",
      domain: "writes",
      title: "Change a member's role",
      description:
        "Use this tool to make a person an organization admin or a member. The last admin cannot be made a member. Organization admins only; a project API key is refused. Changes data.",
      keywords: ["make admin", "role", "promote", "demote", "member role"],
      scope: "organization",
      mutates: true,
      contentAccess: "none",
      params: z.object({
        ...projectScoped,
        memberId,
        role: z.enum(["admin", "member"]).describe("The new role."),
      }),
      async execute(ctx, params) {
        const result = await changeMemberRole(membersCaller(ctx), params, deps);
        if (!result.ok) throw refusal(result);
        return { data: { memberId: params.memberId, role: params.role } };
      },
    }),
    defineOperation({
      id: "remove_member",
      domain: "writes",
      title: "Remove a member",
      description:
        "Use this tool to remove a person from the organization: their account is deleted and they are signed out. The last admin cannot be removed. Organization admins only; a project API key is refused. Changes data.",
      keywords: ["remove member", "delete user", "revoke access", "offboard"],
      scope: "organization",
      mutates: true,
      contentAccess: "none",
      params: z.object({ ...projectScoped, memberId }),
      async execute(ctx, params) {
        const result = await removeMember(membersCaller(ctx), params, deps);
        if (!result.ok) throw refusal(result);
        return { data: { removed: params.memberId } };
      },
    }),
    defineOperation({
      id: "revoke_member_invite",
      domain: "writes",
      title: "Revoke an invite link",
      description:
        "Use this tool to make an invite link stop working before anyone uses it. Find its id with list_members. Organization admins only; a project API key is refused. Changes data.",
      keywords: ["revoke invite", "cancel invite", "invite link"],
      scope: "organization",
      mutates: true,
      contentAccess: "none",
      params: z.object({
        ...projectScoped,
        inviteId: z.string().uuid().describe("The invite's id, as list_members returns it."),
      }),
      async execute(ctx, params) {
        const result = await revokeMemberInvite(membersCaller(ctx), params, deps);
        if (!result.ok) throw refusal(result);
        return { data: { revoked: params.inviteId } };
      },
    }),
  ];
}
