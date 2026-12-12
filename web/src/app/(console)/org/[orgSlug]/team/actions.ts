"use server";

import { revalidatePath } from "next/cache";
import { requireOrganizationScope } from "@/lib/console/scope/organization-scope";
import {
  changeMemberRole,
  createMemberInvite,
  type MembersCaller,
  removeMember,
  revokeMemberInvite,
} from "@/lib/views/members/actions";

/**
 * The open-source Members page's actions (ADR-0027). Each calls the shared action
 * (`lib/views/members/actions.ts`), which checks that the reader is an organization admin; the MCP
 * operations call the same ones (`lib/mcp/operations/members.ts`).
 */

async function caller(slug: string): Promise<MembersCaller> {
  const scope = await requireOrganizationScope(slug);
  return { role: scope.role, accountId: scope.user.id };
}

function done<T extends { ok: boolean }>(slug: string, result: T): T {
  if (result.ok) revalidatePath(`/org/${slug}/team`);
  return result;
}

export async function createMemberInviteAction(slug: string, role: "admin" | "member") {
  return done(slug, await createMemberInvite(await caller(slug), { role }));
}

export async function revokeMemberInviteAction(slug: string, inviteId: string) {
  return done(slug, await revokeMemberInvite(await caller(slug), { inviteId }));
}

export async function changeMemberRoleAction(
  slug: string,
  memberId: string,
  role: "admin" | "member",
) {
  return done(slug, await changeMemberRole(await caller(slug), { memberId, role }));
}

export async function removeMemberAction(slug: string, memberId: string) {
  return done(slug, await removeMember(await caller(slug), { memberId }));
}
