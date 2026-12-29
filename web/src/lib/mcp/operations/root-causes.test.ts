import assert from "node:assert/strict";
import { test } from "node:test";
import type { McpAuthContext } from "@/lib/mcp/auth";
import { type DispatchSuccess, dispatchOperation } from "@/lib/mcp/dispatch";
import { assembleOperations } from "@/lib/mcp/operations";
import { buildRegistry } from "@/lib/mcp/registry";
import type { Organization } from "@/lib/platform/organizations";
import { taskIssuesReportOf } from "@/lib/views/health/task-issues/test-support";
import {
  buildSentimentPage,
  type PageTask,
  type PageTurn,
} from "@/lib/views/traces/sentiment/page-model";
import type { SentimentQuery } from "@/lib/views/traces/sentiment/page-paths";
import { withTaskRequests } from "@/lib/views/traces/sentiment/task-requests";
import { type RootCausesOperationDeps, rootCausesOperations } from "./root-causes";

/**
 * get_root_causes through dispatch with the console's own page model: the
 * reasons, causes and tasks of the panel, with the turn ids an agent opens
 * with get_turn; people's requests only where the caller may read them.
 */

const PROJECT = "11111111-1111-4111-8111-111111111111";
const NOW = new Date("2026-12-17T00:00:00Z");

const KEY: McpAuthContext = {
  kind: "api-key",
  projectId: PROJECT,
  apiKeyId: "key-1",
  scopes: ["*"],
  organization: { id: "org-1", slug: "acme", effectivePlan: "pro" },
};
const OAUTH: McpAuthContext = {
  kind: "oauth",
  externalUserId: "user_abc",
  userId: "u-1",
  memberships: [
    {
      organizationId: "org-1",
      role: "member",
      organization: { id: "org-1", slug: "acme", effectivePlan: "pro" },
    },
  ],
};

const turn: PageTurn = {
  turnId: "turn-2",
  sessionId: "s-1",
  startedAt: new Date("2026-12-16T09:00:00Z"),
  endedAt: new Date("2026-12-16T09:05:00Z"),
  costUsd: null,
  cause: "looped_out",
  causeSource: "rule",
  failures: [],
  unmetSearches: 0,
  satisfaction: null,
  reaction: null,
};
const task: PageTask = {
  taskId: "turn-1",
  sessionId: "s-1",
  turnIds: ["turn-1", "turn-2"],
  startedAt: new Date("2026-12-16T08:59:00Z"),
  endedAt: new Date("2026-12-16T09:05:00Z"),
  costUsd: 0.5,
  tokens: 9000,
  friction: null,
  tier: "t2",
  goalSource: "request",
  result: "not_completed",
  reason: "looped_out",
  cause: "looped_out",
  checked: true,
};

function model(query: SentimentQuery, windowDays: 7 | 30 | 90) {
  return buildSentimentPage(
    {
      projectId: PROJECT,
      windowDays,
      now: NOW,
      turns: [turn],
      sessions: [],
      answers: [],
      tasks: [task],
      intents: new Map(),
      totals: { turns: 2, answered: 0, textTurns: 0, messages: 0, satisfaction: {}, reactions: {} },
      modelConfigured: false,
      costKnown: true,
      capped: false,
      minSessions: 3,
    },
    query,
  );
}

function deps(over: Partial<RootCausesOperationDeps> = {}): RootCausesOperationDeps {
  return {
    getOrganization: async () => ({ id: "org-1", effectivePlan: "pro" }) as unknown as Organization,
    sentimentAnalysisEnabled: async () => true,
    loadRootCauses: async (options) =>
      withTaskRequests(
        model(options.query, options.windowDays),
        options.mayReadContent,
        async () => new Map([["turn-1", "Rebook my sailing to Hydra for Friday"]]),
      ),
    contentOptIn: async () => false,
    ...over,
  };
}

function run(
  params: Record<string, unknown>,
  over: Partial<RootCausesOperationDeps> = {},
  auth = KEY,
) {
  return dispatchOperation(
    "get_root_causes",
    { projectId: PROJECT, ...params },
    { registry: buildRegistry(rootCausesOperations(deps(over))), auth },
  );
}

interface Data {
  windowDays: number;
  filters: { reason: string | null; task: string | null; cause: string | null };
  contentWithheld?: true;
  reasons: Array<{
    reason: string;
    label: string;
    tasks: number;
    causes: Array<{
      cause: string | null;
      label: string;
      meaning: string | null;
      readBy: string;
      tasks: number;
      taskList: Array<{
        taskId: string;
        turnIds: string[];
        failingTurnId: string;
        turns: number;
        costUsd: number | null;
        request: string | null;
      }>;
    }>;
  }>;
}

function ok(result: Awaited<ReturnType<typeof run>>): DispatchSuccess & { data: Data } {
  assert.equal(result.ok, true, `expected success, got ${JSON.stringify(result)}`);
  return result as DispatchSuccess & { data: Data };
}

test("get_root_causes returns the panel's reasons, causes and tasks, with the turn to open", async () => {
  const { data } = ok(await run({ windowDays: 30 }, {}, OAUTH));
  assert.equal(data.windowDays, 30);
  const [reason] = data.reasons;
  assert.equal(reason?.reason, "looped_out");
  assert.equal(reason?.tasks, 1);
  const [cause] = reason!.causes;
  assert.equal(cause?.cause, "looped_out", "the silent cause by name, not No cause found");
  assert.equal(cause?.readBy, "rule");
  assert.ok(cause?.meaning?.includes("step limit"));
  assert.deepEqual(cause?.taskList, [
    {
      taskId: "turn-1",
      sessionId: "s-1",
      startedAt: "2026-12-16T08:59:00.000Z",
      endedAt: "2026-12-16T09:05:00.000Z",
      turns: 2,
      turnIds: ["turn-1", "turn-2"],
      failingTurnId: "turn-2",
      costUsd: 0.5,
      tokens: 9000,
      cause: "looped_out",
      request: "Rebook my sailing to Hydra for Friday",
    },
  ]);
});

test("people's requests are returned only to a caller that may read content", async () => {
  const withheld = ok(await run({}, { contentOptIn: async () => false }));
  assert.equal(withheld.data.contentWithheld, true);
  assert.equal(withheld.data.reasons[0]!.causes[0]!.taskList[0]!.request, null);
  const keyOptedIn = ok(await run({}, { contentOptIn: async () => true }));
  assert.equal(keyOptedIn.data.contentWithheld, undefined);
  assert.equal(
    keyOptedIn.data.reasons[0]!.causes[0]!.taskList[0]!.request,
    "Rebook my sailing to Hydra for Friday",
  );
});

test("the panel's filters reach the loader as the console parses them", async () => {
  let asked: SentimentQuery | null = null;
  ok(
    await run(
      { task: "not_completed", reason: "looped_out", cause: "looped_out", sort: "recent" },
      {
        loadRootCauses: async (options) => {
          asked = options.query;
          return model(options.query, options.windowDays);
        },
      },
    ),
  );
  assert.deepEqual(
    [asked!.filters.task, asked!.filters.reason, asked!.filters.cause, asked!.sort],
    ["not_completed", "looped_out", "looped_out", "recent"],
  );
});

test("listed with every switch off; off, the call is refused with reason sentiment_analysis_off", async () => {
  assert.ok(assembleOperations({}).some((operation) => operation.id === "get_root_causes"));
  const result = await run({}, { sentimentAnalysisEnabled: async () => false });
  assert.equal(result.ok, false);
  assert.match(JSON.stringify(result), /sentimentAnalysis/);
  assert.match(JSON.stringify(result), /sentiment_analysis_off/);
});

test("each root cause names the issues behind its tasks, as the panel links them", async () => {
  type Causes = {
    reasons: { causes: { issues?: { id: string; tasks: number; href: string }[] }[] }[];
  };
  const id = "repeated_call:search|x";
  const report = taskIssuesReportOf([{ issue: id, result: "not_completed", count: 1 }]);
  const matched = new Map([["turn-1", { main: id, also: [] }]]);
  const causeOf = async (over: Partial<RootCausesOperationDeps>) =>
    ((await run({}, over)) as DispatchSuccess & { data: Causes }).data.reasons[0]?.causes[0];
  const cause = await causeOf({ loadTaskIssues: async () => ({ ...report, matched }) });
  assert.deepEqual(
    cause?.issues?.map((issue) => [issue.id, issue.tasks]),
    [[id, 1]],
  );
  assert.match(cause?.issues?.[0]?.href ?? "", /health\?days=30&peek=repeated_call/);
  // Not matched, the field is left out; matched with none, it is empty.
  assert.equal((await causeOf({}))?.issues, undefined);
  assert.deepEqual(
    (await causeOf({ loadTaskIssues: async () => ({ ...report, matched: new Map() }) }))?.issues,
    [],
  );
});
