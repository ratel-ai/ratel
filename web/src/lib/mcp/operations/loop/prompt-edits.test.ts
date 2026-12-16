import assert from "node:assert/strict";
import { test } from "node:test";
import type { McpAuthContext } from "@/lib/mcp/auth";
import { McpOperationError } from "@/lib/mcp/errors";
import { assembleOperations } from "@/lib/mcp/operations";
import { getLogger } from "@/lib/platform/logger";
import type { PromptEditProposalRow } from "@/lib/views/prompt-edits/schema";
import { type PromptEditOperationDeps, promptEditOperations } from "./prompt-edits";

const PROJECT = "11111111-1111-4111-8111-111111111111";
const PROPOSAL = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

const member = {
  kind: "oauth",
  externalUserId: "user-1",
  userId: "u1",
  memberships: [],
} as unknown as McpAuthContext;

function harness(over: Partial<PromptEditOperationDeps> = {}) {
  const queued: unknown[] = [];
  const opened: unknown[] = [];
  const tested: unknown[] = [];
  const deps: PromptEditOperationDeps = {
    queue: async (projectId, payload) => {
      queued.push([projectId, payload]);
      return { queued: true };
    },
    openPullRequest: async (input) => {
      opened.push(input);
      return {
        ok: true,
        proposal: {
          status: "pr_open",
          prUrl: "https://github.com/a/b/pull/1",
        } as PromptEditProposalRow,
      };
    },
    testFix: async (input) => {
      tested.push(input);
      return {
        ok: true,
        created: true,
        test: {
          id: "test-1",
          status: "running",
          evalName: "Refunds",
          refusalMessage: null,
        } as never,
      };
    },
    ...over,
  };
  const ops = new Map(promptEditOperations(deps).map((operation) => [operation.id, operation]));
  const run = (id: string, params: Record<string, unknown>) => {
    const operation = ops.get(id);
    assert.ok(operation);
    return operation.execute(
      { auth: member, projectId: PROJECT, organizationId: "org-1", logger: getLogger("test") },
      operation.params.parse({ projectId: PROJECT, ...params }),
    );
  };
  return { run, queued, opened, tested };
}

test("propose_prompt_edits queues the job in the caller's name", async () => {
  const { run, queued } = harness();
  await run("propose_prompt_edits", { redraft: true });
  assert.deepEqual(queued, [[PROJECT, { redraft: true, requestedBy: "user-1" }]]);
});

test("open_prompt_edit_pull_request takes a prompt fix id, and a blocked one answers conflict", async () => {
  const { run, opened } = harness();
  const result = await run("open_prompt_edit_pull_request", { fixId: `prompt:${PROPOSAL}` });
  assert.deepEqual(result.data, {
    status: "pr_open",
    pullRequest: "https://github.com/a/b/pull/1",
  });
  assert.deepEqual(opened, [{ projectId: PROJECT, proposalId: PROPOSAL, actor: "user-1" }]);
  await assert.rejects(
    run("open_prompt_edit_pull_request", { fixId: "craft:1" }),
    (error: unknown) => error instanceof McpOperationError && error.code === "invalid_params",
  );
  const blocked = harness({
    openPullRequest: async () => ({ ok: false, error: "blocked", message: "Link the repository." }),
  });
  await assert.rejects(
    blocked.run("open_prompt_edit_pull_request", { fixId: `prompt:${PROPOSAL}` }),
    /Link the repository/,
  );
});

test("the prompt edit tools exist only with fixRequests", () => {
  const ids = (options: { fixRequests?: boolean }) =>
    assembleOperations({ clickhouse: false, ...options }).map((operation) => operation.id);
  assert.ok(!ids({}).includes("propose_prompt_edits"));
  assert.ok(ids({ fixRequests: true }).includes("propose_prompt_edits"));
  assert.ok(ids({ fixRequests: true }).includes("open_prompt_edit_pull_request"));
  assert.ok(ids({ fixRequests: true }).includes("test_fix"));
  assert.ok(!ids({}).includes("test_fix"));
});

test("test_fix starts the fix's sandbox test in the caller's name, and says not_testable as a conflict", async () => {
  const { run, tested } = harness();
  const result = await run("test_fix", { fixId: `prompt:${PROPOSAL}`, eval: "Refunds" });
  assert.deepEqual(result.data, {
    testId: "test-1",
    status: "running",
    started: true,
    eval: "Refunds",
    refusal: null,
  });
  assert.deepEqual(tested, [
    {
      projectId: PROJECT,
      organizationId: "org-1",
      fixId: `prompt:${PROPOSAL}`,
      evalName: "Refunds",
      actor: "user-1",
    },
  ]);
  const refused = harness({
    testFix: async () => ({ ok: false, error: "not_testable", message: "Only a Catalog prompt." }),
  });
  await assert.rejects(
    refused.run("test_fix", { fixId: `prompt:${PROPOSAL}` }),
    (error: unknown) => error instanceof McpOperationError && error.code === "conflict",
  );
});
