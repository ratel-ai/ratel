import assert from "node:assert/strict";
import { test } from "node:test";
import { buildProblemsDemo, problemsDemoRows } from "@/lib/console/seed/problems-demo";
import type { McpAuthContext } from "@/lib/mcp/auth";
import { type DispatchSuccess, dispatchOperation } from "@/lib/mcp/dispatch";
import { type LoopOperationDeps, loopReadOperations } from "@/lib/mcp/operations/loop";
import { buildRegistry } from "@/lib/mcp/registry";
import type { Organization } from "@/lib/platform/organizations";
import { analyzeProblems } from "@/lib/readings/trace-problems/analyze";
import { resolveProblemThresholds } from "@/lib/readings/trace-problems/thresholds";
import type { ArchiveInput, ArchiveResult, FixRef, IssueRef } from "@/lib/views/fixes/archive";
import type { ArchivedFix } from "@/lib/views/fixes/archived";
import { fixStats } from "@/lib/views/fixes/select";
import type { Fix, FixesModel } from "@/lib/views/fixes/types";
import type { ArchivedHealthIssue } from "@/lib/views/health/session-issues/archived";
import type { ProblemsPageRequest } from "@/lib/views/health/session-issues/page-load";
import { buildProblemsPage } from "@/lib/views/health/session-issues/page-model";
import { type ArchiveOperationDeps, archiveOperations, fixRefOf, issueRefOf } from "./archive";
import { defaultHealthDeps, type HealthOperationDeps, healthOperations } from "./health";

/** set_issue_archived and set_fix_archived (RC-2066): behind `sessionIssues`, through the console's writes, with the four events. */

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
  return dispatchOperation(id, params, {
    contentOptIn: async () => true,
    registry: buildRegistry(archiveOperations(deps)),
    auth,
  });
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
    assert.match(body.message, /sessionIssues/);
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

/**
 * The two reads with archiving (RC-2079): `get_session_issues` and `list_fixes` leave archived
 * items out by default, list them apart with `includeArchived`, and refuse it while the flag is off.
 */

const ARCHIVED_AT = "2026-12-09T08:00:00.000Z";
const org = {
  id: "org-1",
  slug: "acme",
  planOverride: "pro",
  limitOverrides: {},
} as unknown as Organization;
const healthIssue: ArchivedHealthIssue = {
  id: `health:${ID}`,
  signalId: ID,
  title: "Tool keeps failing",
  subject: "get_order",
  archivedAt: ARCHIVED_AT,
};

/** The page's own model over the demo reading; archived issue ids leave it when archiving is on. */
function issuesPage(request: ProblemsPageRequest, archivedIds: readonly string[]) {
  const analysis = analyzeProblems(
    problemsDemoRows(buildProblemsDemo({ anchorMs: Date.UTC(2026, 10, 9, 12) }).events),
    { thresholds: resolveProblemThresholds({}), windowMs: 14 * 86_400_000, requireEvidence: true },
  );
  return buildProblemsPage({
    projectId: request.projectId,
    query: request.query,
    analysis,
    ...(request.archive ? { archived: new Map(archivedIds.map((id) => [id, ARCHIVED_AT])) } : {}),
  });
}

async function readIssues(
  params: Record<string, unknown>,
  on: boolean,
  archivedIds: string[] = [],
) {
  const deps: HealthOperationDeps = {
    ...defaultHealthDeps,
    getOrganization: async () => org,
    sessionIssuesEnabled: async () => true,
    sessionIssueWaitsEnabled: async () => false,
    sessionIssueCoverageEnabled: async () => false,
    loadSessionIssues: async (request) => issuesPage(request, archivedIds),
    issueArchiveEnabled: async () => on,
    loadArchivedHealthIssues: async () => [healthIssue],
    contentOptIn: async () => true,
    now: () => new Date("2026-11-10T00:00:00.000Z"),
  };
  return dispatchOperation(
    "get_session_issues",
    { projectId: PROJECT, windowDays: 30, ...params },
    { contentOptIn: async () => true, registry: buildRegistry(healthOperations(deps)), auth },
  );
}

interface IssuesOut {
  issueCount: number;
  issues: { id: string }[];
  archivedCount?: number;
  archived?: { issues: { id: string; archivedAt: string }[]; healthIssues: ArchivedHealthIssue[] };
}

const ok = <T>(result: Awaited<ReturnType<typeof dispatchOperation>>): T => {
  assert.equal(result.ok, true, JSON.stringify(result));
  return (result as DispatchSuccess).data as T;
};

const refusedForFlag = (result: Awaited<ReturnType<typeof dispatchOperation>>) => {
  const body = result as unknown as { ok: boolean; error: string; message: string };
  assert.deepEqual([body.ok, body.error], [false, "forbidden"]);
  assert.match(body.message, /sessionIssues/);
};

test("get_session_issues leaves an archived issue out by default, and lists it apart with includeArchived", async () => {
  const before = ok<IssuesOut>(await readIssues({}, true));
  const target = before.issues[0]!.id;

  const listed = ok<IssuesOut>(await readIssues({}, true, [target]));
  assert.equal(
    listed.issues.some((issue) => issue.id === target),
    false,
  );
  assert.equal(listed.issueCount, before.issueCount - 1);
  assert.equal(listed.archivedCount, 1);
  assert.equal(listed.archived, undefined);

  const all = ok<IssuesOut>(await readIssues({ includeArchived: true }, true, [target]));
  assert.equal(
    all.issues.some((issue) => issue.id === target),
    false,
  );
  assert.deepEqual(
    all.archived?.issues.map((issue) => [issue.id, issue.archivedAt]),
    [[target, ARCHIVED_AT]],
  );
  assert.deepEqual(all.archived?.healthIssues, [
    {
      id: healthIssue.id,
      title: healthIssue.title,
      subject: healthIssue.subject,
      archivedAt: ARCHIVED_AT,
    },
  ]);
});

test("get_session_issues with archiving off answers as before, and refuses includeArchived naming the flag", async () => {
  const off = ok<IssuesOut & Record<string, unknown>>(await readIssues({}, false, [ID]));
  assert.equal("archivedCount" in off, false);
  assert.equal("archived" in off, false);
  refusedForFlag(await readIssues({ includeArchived: true }, false));
});

function openFix(id: string, title: string): Fix {
  return {
    id,
    source: "issue",
    sourceId: id.split(":")[1]!,
    aliases: [id],
    title,
    short: title,
    why: title,
    kind: "reliability" as Fix["kind"],
    kindLabel: "Reliability",
    group: "agent" as Fix["group"],
    status: "open",
    subject: { tools: [], tasks: [], topics: [] },
    effect: null,
    gain: null,
    evidence: { strength: "solid", label: "Solid", detail: "Seen 12 times" },
    issues: [],
    actions: {
      apply: false,
      dismiss: true,
      revert: false,
      catalogHref: null,
      copy: null,
      descriptionHref: null,
    },
    detail: { source: "issue", changes: [], caveat: null },
    rank: { tier: 1, score: 0.3, count: 12 },
    appliedAt: null,
  } as unknown as Fix;
}

const KEPT = `session:${ID}`;
const GONE = "craft:44444444-4444-4444-8444-444444444444";
const archivedFix: ArchivedFix = {
  id: GONE,
  kind: "drafted_fix",
  ref: { kind: "drafted_fix", proposalId: "44444444-4444-4444-8444-444444444444" },
  title: "Add a find_order tool",
  label: "Drafted tool",
  archivedAt: ARCHIVED_AT,
};

/** The Fixes model as the store reads it with GONE archived: only KEPT is open. */
function readFixes(params: Record<string, unknown>, on: boolean) {
  const open = openFix(KEPT, "Fail clearly in get_order");
  const model = {
    projectId: PROJECT,
    open: [open],
    applied: [],
    stats: fixStats([open]),
    failed: [],
    rewritesOn: false,
    overridesAdopted: null,
  } as unknown as FixesModel;
  const deps = {
    loadProjectFixes: async () => model,
    loadProjectFixesWithIntents: async () => model,
    listProjectShipments: async () => [],
    listEvalBadges: async () => [],
    latestFixDraft: async () => null,
    issueArchiveEnabled: async () => on,
    loadArchivedFixes: async () => [archivedFix],
  } as unknown as LoopOperationDeps;
  return dispatchOperation(
    "list_fixes",
    { projectId: PROJECT, ...params },
    { contentOptIn: async () => true, registry: buildRegistry(loopReadOperations(deps)), auth },
  );
}

interface FixesOut {
  count: number;
  fixes: { id: string }[];
  archived?: { id: string; kind: string; title: string; label: string; archivedAt: string }[];
}

test("list_fixes leaves an archived fix out by default, and lists it apart with includeArchived", async () => {
  const listed = ok<FixesOut>(await readFixes({ status: "open" }, true));
  assert.deepEqual(
    listed.fixes.map((fix) => fix.id),
    [KEPT],
  );
  assert.equal(listed.archived, undefined);

  const all = ok<FixesOut>(await readFixes({ status: "open", includeArchived: true }, true));
  assert.deepEqual(
    all.fixes.map((fix) => fix.id),
    [KEPT],
  );
  assert.deepEqual(all.archived, [
    {
      id: GONE,
      kind: "drafted_fix",
      title: archivedFix.title,
      label: "Drafted tool",
      archivedAt: ARCHIVED_AT,
    },
  ]);
});

test("list_fixes with archiving off refuses includeArchived naming the flag", async () => {
  refusedForFlag(await readFixes({ includeArchived: true }, false));
  const off = ok<FixesOut>(await readFixes({ status: "open" }, false));
  assert.equal("archived" in off, false);
});
