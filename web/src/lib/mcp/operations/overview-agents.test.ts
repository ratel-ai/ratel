import assert from "node:assert/strict";
import { test } from "node:test";
import type { McpAuthContext } from "@/lib/mcp/auth";
import { agentsForProjectCaller } from "./overview";

/** get_overview reads the `agents` flag of the project's own organization (review m2). */

const ORG_A = "22222222-2222-4222-8222-222222222222";
const ORG_B = "66666666-6666-4666-8666-666666666666";
const PROJECT = "11111111-1111-4111-8111-111111111111";

test("a member of two organizations gets Needs you by the flag of the project's organization", async () => {
  const auth: McpAuthContext = {
    kind: "oauth",
    externalUserId: "ext-ada",
    userId: "u-ada",
    memberships: [ORG_B, ORG_A].map((id) => ({
      organizationId: id,
      role: "member",
      organization: { id, slug: id, effectivePlan: "pro" },
    })),
  };
  const asked: Array<string | undefined> = [];
  const on = await agentsForProjectCaller(
    { id: PROJECT, organizationId: ORG_A },
    auth,
    async (s) => {
      asked.push(s.organizationId);
      return s.organizationId === ORG_A;
    },
  );
  assert.deepEqual(asked, [ORG_A]);
  assert.equal(on, true);
});
