import assert from "node:assert/strict";
import { describe, test } from "node:test";
import type { SessionPort } from "./session";

/**
 * The fixture of one edition: an organization, a member of it with their email, and an
 * organization that this member is not in.
 */
export type MemberEmailFixture = {
  port: SessionPort;
  organizationId: string;
  /** `email` null: the edition knows no email of its people (OSS), so memberEmail is null. */
  member: { externalId: string; email: string | null };
  /** An organization the member does not belong to. */
  otherOrganizationId: string;
};

/**
 * What every edition's `SessionPort.memberEmail` does: the email of a member of the organization,
 * and null for anyone else, so a Slack DM goes only to a person of that organization and the build
 * page says `no_email` when there is none. Imported by the test of each session adapter.
 */
export function memberEmailContract(
  label: string,
  make: () => MemberEmailFixture | Promise<MemberEmailFixture>,
): void {
  describe(`SessionPort.memberEmail contract: ${label}`, () => {
    test("the edition implements memberEmail", async () => {
      const { port } = await make();
      assert.equal(typeof port.memberEmail, "function");
    });

    test("a member of the organization: their email, or null when the edition knows none", async () => {
      const { port, organizationId, member } = await make();
      assert.equal(await port.memberEmail?.(organizationId, member.externalId), member.email);
    });

    test("a person who is not a member: null", async () => {
      const { port, organizationId } = await make();
      assert.equal(await port.memberEmail?.(organizationId, "user_nobody_here"), null);
    });

    test("the member, read in an organization they are not in: null (no email across organizations)", async () => {
      const { port, otherOrganizationId, member } = await make();
      assert.equal(await port.memberEmail?.(otherOrganizationId, member.externalId), null);
    });
  });
}
