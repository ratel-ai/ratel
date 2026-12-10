import assert from "node:assert/strict";
import { test } from "node:test";
import type { McpAuthContext } from "@/lib/mcp/auth";
import { type DispatchSuccess, dispatchOperation } from "@/lib/mcp/dispatch";
import { buildRegistry } from "@/lib/mcp/registry";
import type { Organization } from "@/lib/platform/organizations";
import type { ArchiveInput, ArchiveResult, FixRef, IssueRef } from "@/lib/views/fixes/archive";
import type { FixesModel } from "@/lib/views/fixes/types";
import { type ArchiveOperationDeps, archiveOperations, fixRefOf, issueRefOf } from "./archive";

/** set_issue_archived and set_fix_archived (RC-2066): behind `issueArchive`, through the console's writes, with the four events. */

const PROJECT = "11111111-1111-4111-8111-111111111111";
const ID = "22222222-2222-4222-8222-222222222222";
const auth: McpAuthContext = {
  kind: "api-key",
  projectId: PROJECT,
  apiKeyId: "key-1",
  scopes: ["*"],
  organization: { id: "org-1", slug: "acme", effectivePlan: "pro" },
};

interface Calls {
  issues: ArchiveInput<IssueRef>[];
  fixes: ArchiveInput<FixRef>[];
  events: { name: string; properties: Record<string, unknown> }[];
}

function run(
  id: string,
  params: Record<string, unknown>,
  calls: Calls,
  over: Partial<ArchiveOperationDeps> = {},
) {
  const deps: ArchiveOperationDeps = {
    getOrganization: async () => ({ id: "org-1" }) as Organization,
    issueArchiveEnabled: async () => true,
    setIssueArchived: async (input): Promise<ArchiveResult> => {
      calls.issues.push(input);
      return { ok: true, changed: 1 };
    },
    setFixArchived: async (input): Promise<ArchiveResult> => {
      calls.fixes.push(input);
      return { ok: true, changed: 2 };
    },
    loadProjectFixes: async () =>
      ({
        open: [
          {
            id: `session:${ID}`,
            sourceId: ID,
            aliases: [`session:${ID}`, "session:33333333-3333-4333-8333-333333333333"],
          },
        ],
      }) as unknown as FixesModel,
    trackServerEvent: (async (
      name: string,
      _context: unknown,
      properties: Record<string, unknown>,
    ) => {
      calls.events.push({ name, properties });
    }) as ArchiveOperationDeps["trackServerEvent"],
    now: () => new Date("2026-12-10T00:00:00Z"),
    ...over,
  };
  return dispatchOperation(id, params, { registry: buildRegistry(archiveOperations(deps)), auth });
}

const fresh = (): Calls => ({ issues: [], fixes: [], events: [] });

test("both tools are writes and say they change something", () => {
  for (const operation of archiveOperations()) {
    assert.equal(operation.mutates, true);
    assert.match(operation.description, /^Changes something/);
  }
});

test("with the switch off both refuse with forbidden, name the flag and write nothing", async () => {
  const calls = fresh();
  for (const [id, params] of [
    ["set_issue_archived", { issueId: "error_group:get_order|abc", archived: true }],
    ["set_fix_archived", { fixId: `craft:${ID}`, archived: false }],
  ] as const) {
    const result = await run(id, params, calls, { issueArchiveEnabled: async () => false });
    assert.equal(result.ok, false);
    const body = result as unknown as { error: string; message: string };
    assert.equal(body.error, "forbidden");
    assert.match(body.message, /issueArchive/);
  }
  assert.deepEqual(calls, fresh());
});

test("set_issue_archived archives and puts back a session issue and an Agent health issue, with its events", async () => {
  const calls = fresh();
  const archived = await run(
    "set_issue_archived",
    { issueId: "error_group:get_order|abc", archived: true },
    calls,
  );
  assert.equal(archived.ok, true);
  assert.deepEqual((archived as DispatchSuccess).data, {
    issueId: "error_group:get_order|abc",
    archived: true,
  });
  await run("set_issue_archived", { issueId: `health:${ID}`, archived: false }, calls);
  assert.deepEqual(
    calls.issues.map((input) => [input.ref, input.archived, input.enabled, input.by]),
    [
      [
        { kind: "session_issue", issueKind: "error_group", subjectKey: "get_order|abc" },
        true,
        true,
        `project:${PROJECT}`,
      ],
      [{ kind: "health_issue", signalId: ID }, false, true, `project:${PROJECT}`],
    ],
  );
  assert.deepEqual(calls.events, [
    {
      name: "issue_archived",
      properties: {
        object_action: "issue_archived",
        object_kind: "session_issue",
        changed: 1,
        surface: "mcp",
      },
    },
    {
      name: "issue_restored",
      properties: {
        object_action: "issue_restored",
        object_kind: "health_issue",
        changed: 1,
        surface: "mcp",
      },
    },
  ]);
});

test("set_fix_archived archives every stored issue an open session fix stands for, and puts back by the archived id", async () => {
  const calls = fresh();
  await run("set_fix_archived", { fixId: `session:${ID}`, archived: true }, calls);
  await run("set_fix_archived", { fixId: `rewrite:${ID}`, archived: false }, calls);
  assert.deepEqual(
    calls.fixes.map((input) => [input.ref, input.archived]),
    [
      [{ kind: "session_fix", issueIds: [ID, "33333333-3333-4333-8333-333333333333"] }, true],
      [{ kind: "rewrite", proposalId: ID }, false],
    ],
  );
  assert.deepEqual(
    calls.events.map((event) => [event.name, event.properties.object_kind]),
    [
      ["fix_archived", "session_fix"],
      ["fix_restored", "rewrite"],
    ],
  );
});

test("a refusal from the store is a conflict that says why, and nothing is emitted", async () => {
  const calls = fresh();
  const result = await run("set_fix_archived", { fixId: `craft:${ID}`, archived: false }, calls, {
    setFixArchived: async () => ({
      ok: false,
      reason: "replaced",
      message: "A newer reading replaced this fix.",
    }),
  });
  const body = result as unknown as { ok: boolean; error: string; reason: string };
  assert.deepEqual([body.ok, body.error, body.reason], [false, "conflict", "replaced"]);
  assert.deepEqual(calls.events, []);
});

test("ids are read as get_session_issues and list_fixes give them", () => {
  assert.deepEqual(issueRefOf("guessed_tool:find|x:y"), {
    kind: "session_issue",
    issueKind: "guessed_tool",
    subjectKey: "find|x:y",
  });
  assert.deepEqual(issueRefOf(ID), { kind: "health_issue", signalId: ID });
  assert.deepEqual(fixRefOf(`craft:${ID}`, null), { kind: "drafted_fix", proposalId: ID });
  assert.deepEqual(fixRefOf(`session:${ID}`, null), { kind: "session_fix", issueIds: [ID] });
  assert.throws(() => fixRefOf(`issue:${ID}`, null));
  assert.throws(() => issueRefOf("nocolon"));
});
