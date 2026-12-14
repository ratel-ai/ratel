import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { drizzle } from "drizzle-orm/pglite";
import { telemetryReadStore, withTelemetryReads } from "@/lib/platform/clickhouse/read-store";
import { CLICKHOUSE_SKIP, setClickHouseForWrites } from "@/lib/platform/clickhouse/test-support";
import type { getDb } from "@/lib/platform/db/client";
import * as platform from "@/lib/platform/db/tables";
import { PROJECT, traceDatabase } from "@/lib/synthesis/metrics/trace-fixture";
import { backfillToClickHouse } from "@/lib/synthesis/rql/tests/clickhouse-backfill-fixture";
import {
  createRqlTestClickHouse,
  type RqlTestClickHouse,
} from "@/lib/synthesis/rql/tests/clickhouse-support";
import { spanTraceSource } from "./builder/adapters/drizzle";
import { listCodeAgents } from "./code-agents/service";
import { codeAgentLinkStore, traceCommitStore } from "./links/store";
import { listReleases } from "./releases/store";
import { recordingStore } from "./simulators/adapters/drizzle-store";
import { repositoryStatusCounts } from "./status/counts";

/**
 * The trace reads of the repository views give the same answer from ClickHouse as from Postgres
 * (ADR-0025, stage 5): the commits, releases and guesses of `trace_commits`, the agent keys the
 * links score, the builder's replay cases and the simulators' tool calls. Spans are seeded in
 * Postgres and reach ClickHouse through the backfill; the repository tables stay in Postgres.
 * Without `TEST_CLICKHOUSE_URL` it skips.
 */

const skip = CLICKHOUSE_SKIP;
let database: Awaited<ReturnType<typeof traceDatabase>>;
let ch: RqlTestClickHouse;
let restore: () => Promise<void>;
let db: ReturnType<typeof getDb>;

const NOW = new Date("2026-11-04T00:00:00Z");
const SINCE = new Date("2026-10-30T00:00:00Z");
const SUPPORT_AGENT = "c0de0000-0000-4000-8000-000000000001";
const HELPER_AGENT = "c0de0000-0000-4000-8000-000000000002";

before(async () => {
  if (skip) return;
  database = await traceDatabase();
  db = drizzle(database.client, { schema: platform }) as unknown as ReturnType<typeof getDb>;
  await seed();
  ch = await createRqlTestClickHouse();
  await backfillToClickHouse(ch, database.db, [PROJECT], NOW.getTime());
  restore = await setClickHouseForWrites(ch.telemetry.settings);
});

after(async () => {
  if (skip) return;
  await restore();
  await ch.drop();
  await database.client.close();
});

test("the traces of trace_commits: a commit, a release, a guess", { skip }, async () => {
  const store = traceCommitStore(db);
  for (const limit of [1, 2, 50])
    await same(`pendingTraces ${limit}`, () => store.pendingTraces(PROJECT, SINCE, limit));
  const pending = await store.pendingTraces(PROJECT, SINCE, 50);
  assert.deepEqual(
    pending.map((row) => [row.traceId, row.commit]),
    [
      ["c1", "abcdef1"],
      ["c2", "ABCDEF12"],
      ["c6", "abc1234"],
    ],
  );

  for (const limit of [1, 50])
    await same(`versionedTraces ${limit}`, () => store.versionedTraces(PROJECT, SINCE, limit));
  const versioned = await store.versionedTraces(PROJECT, SINCE, 50);
  assert.deepEqual(
    versioned.map((row) => [row.traceId, row.version, row.services]),
    [
      ["c6", "1.0.0", []],
      ["c2", "v2.0.1", ["api", "acme"]],
      ["c1", "1.2.0", []],
    ],
  );

  for (const limit of [1, 2, 50])
    await same(`unattributedTraces ${limit}`, () =>
      store.unattributedTraces(PROJECT, SINCE, limit),
    );
  const guessed = await store.unattributedTraces(PROJECT, SINCE, 50);
  assert.deepEqual(
    guessed.map((row) => [row.traceId, row.repositoryId, row.environment]),
    [
      ["c3", 4242, "prod"],
      ["c4", 4242, null],
    ],
  );
});

test("the agent keys of the links and of Settings > Repositories", { skip }, async () => {
  const profiles = await same("agentKeys", async () =>
    (await codeAgentLinkStore(db).agentKeys(PROJECT, SINCE)).map((row) => ({
      ...row,
      models: [...row.models].sort(),
      tools: [...row.tools].sort(),
      prompts: [...row.prompts].sort(),
      scopes: [...row.scopes].sort(),
      providers: [...row.providers].sort(),
      callers: [...row.callers].sort(),
    })),
  );
  assert.deepEqual(
    profiles.map((row) => row.agentKey),
    ["support", "helper"],
  );
  assert.deepEqual(profiles[0]?.tools, ["lookup_order", "refund"]);
  assert.deepEqual(profiles[1]?.callers, ["support"]);
  const listed = await same("listCodeAgents", async () => {
    const list = await listCodeAgents(PROJECT, { now: NOW }, db);
    return list.agentKeys;
  });
  assert.deepEqual(listed, ["helper", "support"]);
});

test("the builder's replay cases and the simulators' tool calls", { skip }, async () => {
  const source = spanTraceSource(db, () => NOW);
  assert.equal(await same("count", () => source.count(PROJECT, "support")), 8);
  for (const limit of [1, 3, 10])
    await same(`cases ${limit}`, () => source.cases(PROJECT, "support", limit));
  const [newest] = await source.cases(PROJECT, "support", 1);
  assert.equal(newest?.traceId, "c7");

  const recordings = recordingStore(db);
  for (const limit of [1, 50])
    await same(`toolCalls ${limit}`, () => recordings.toolCalls(PROJECT, "support", SINCE, limit));
  const calls = await recordings.toolCalls(PROJECT, "support", SINCE, 50);
  assert.deepEqual(
    calls.map((call) => [call.traceId, call.tool, call.args, call.result]),
    [
      ["c1", "lookup_order", { id: 7 }, { status: "shipped" }],
      ["c3", "refund", {}, "refunded"],
    ],
  );
});

test("RTL-2248: the releases and a repository's status counts", { skip }, async () => {
  const releases = await same("listReleases", () =>
    listReleases(PROJECT, { now: NOW, days: 30 }, db),
  );
  assert.ok(releases.length >= 2, "releases read");
  assert.ok(
    releases.some((row) => row.commit !== null),
    "a release with a commit",
  );
  await same("listReleases 2 days", () => listReleases(PROJECT, { now: NOW, days: 2 }, db));
  for (const agentKeys of [["support"], ["helper"], ["support", "helper"], [], ["nobody"]]) {
    const counts = await same(`repositoryStatusCounts ${agentKeys}`, () =>
      repositoryStatusCounts({ projectId: PROJECT, repositoryId: 4242, agentKeys, now: NOW }, db),
    );
    if (agentKeys.length === 1 && agentKeys[0] === "support") {
      assert.deepEqual(counts.withCommit, { inferred: 1, attribute: 1 });
      assert.ok(counts.uncommitted, "a trace with no commit");
    }
  }
});

async function same<T>(label: string, read: () => Promise<T>): Promise<T> {
  const pg = await withTelemetryReads("postgres", read);
  const fromCh = await withTelemetryReads("clickhouse", () => {
    assert.equal(telemetryReadStore(), "clickhouse");
    return read();
  });
  assert.deepEqual(normal(fromCh), normal(pg), label);
  return pg;
}

function normal(value: unknown): unknown {
  if (value instanceof Date) return value.toISOString();
  if (Array.isArray(value)) return value.map(normal);
  if (value && typeof value === "object")
    return Object.fromEntries(
      Object.entries(value)
        .sort(([a], [b]) => (a < b ? -1 : 1))
        .map(([key, item]) => [key, normal(item)]),
    );
  return value;
}

/**
 * Two linked repositories (4242 on `main`, 5151 on `trunk`), a code agent on each (`support`,
 * `helper`), and these traces of the window (each known 5 minutes after its start):
 * c1 11-01 10:00 support  root commit abcdef1, release " 1.2.0 "; a tool call with a result
 * c2 11-01 11:00 support  a child's commit ABCDEF12; the root's "nightly", the child's v2.0.1 (api/acme)
 * c3 11-01 12:00 support  commit "not-a-sha", no release, prod; a tool call with a text result
 * c4 11-01 13:00 support, helper  nothing: a guess of each repository (5151 has no event)
 * c5 11-01 14:00 helper   nothing, and no event of 5151: no guess
 * c6 11-01 15:00 support  commit abc1234, release 1.0.0, an inferred commit already
 * c7 11-01 16:00 support  commit and release, an attribute commit already: none of the three
 * c8 10-31 10:00 support  nothing, before the first push: no guess
 * old 10-20 support  out of the window
 */
async function seed(): Promise<void> {
  const support = (attributes: Record<string, unknown> = {}, extra = {}) => ({
    name: "chat",
    agentKey: "support",
    model: "model-a",
    attributes,
    ...extra,
  });
  const tool = (name: string, args: unknown, result: unknown) =>
    support(
      {
        "gen_ai.tool.name": name,
        ...(args === undefined ? {} : { "gen_ai.tool.call.arguments": args }),
        "gen_ai.tool.call.result": result,
      },
      { scopeName: "agents", providerName: "openai" },
    );
  const messages = (role: string, text: string) => [
    { role, parts: [{ type: "text", content: text }] },
  ];
  await database.seed([
    {
      id: "c1",
      startedAt: "2026-11-01T10:00:00Z",
      root: {
        attributes: { "vcs.ref.head.revision": "abcdef1", "service.version": " 1.2.0 " },
      },
      spans: [
        support({
          "gen_ai.input.messages": messages("user", "where is order 7?"),
          "vcs.ref.head.revision": "fffffff",
        }),
        tool("lookup_order", { id: 7 }, { status: "shipped" }),
        support({ "gen_ai.output.messages": messages("assistant", "it shipped") }),
      ],
    },
    {
      id: "c2",
      startedAt: "2026-11-01T11:00:00Z",
      root: { attributes: { "service.version": "nightly" } },
      spans: [
        support(
          {
            "vcs.ref.head.revision": "ABCDEF12",
            "service.version": "v2.0.1",
            "service.namespace": "acme",
          },
          { serviceName: "api" },
        ),
      ],
    },
    {
      id: "c3",
      startedAt: "2026-11-01T12:00:00Z",
      root: {
        attributes: {
          "vcs.ref.head.revision": "not-a-sha",
          "deployment.environment.name": "prod",
        },
      },
      spans: [tool("refund", undefined, "refunded"), support({ "gen_ai.tool.name": null })],
    },
    {
      id: "c4",
      startedAt: "2026-11-01T13:00:00Z",
      spans: [support(), { name: "chat", agentKey: "helper", callerAgentKey: "support" }],
    },
    {
      id: "c5",
      startedAt: "2026-11-01T14:00:00Z",
      spans: [{ name: "chat", agentKey: "helper", model: "model-b", callerAgentKey: "support" }],
    },
    {
      id: "c6",
      startedAt: "2026-11-01T15:00:00Z",
      root: { attributes: { "vcs.ref.head.revision": "abc1234", "service.version": "1.0.0" } },
      spans: [support()],
    },
    {
      id: "c7",
      startedAt: "2026-11-01T16:00:00Z",
      root: { attributes: { "vcs.ref.head.revision": "abc5678", "service.version": "1.1.0" } },
      spans: [support()],
    },
    { id: "c8", startedAt: "2026-10-31T10:00:00Z", spans: [support()] },
    { id: "old", startedAt: "2026-10-20T10:00:00Z", spans: [support()] },
  ]);
  await database.client.exec(`
    update otel_trace_summaries set updated_at = started_at + interval '5 minutes'
      where project_id = '${PROJECT}';
    update otel_trace_summaries set properties = '{"release": "1.0.0"}' where trace_id in ('c6', 'c4');
    update otel_trace_summaries set properties = '{"release": "1.1.0"}' where trace_id = 'c7';
    update otel_trace_summaries set properties = '{"release": " "}' where trace_id = 'c3';
    insert into project_repositories (project_id, repository_id, full_name, installation_id, default_branch, linked_by) values
      ('${PROJECT}', 4242, 'acme/support', 77, 'main', 'user_1'),
      ('${PROJECT}', 5151, 'acme/helper', 77, 'trunk', 'user_1');
    insert into code_agents (id, project_id, repository_id, folder, language, name, entry_point,
        framework, detected_at_sha, status) values
      ('${SUPPORT_AGENT}', '${PROJECT}', 4242, 'agents/support', 'python', 'support', 'agent.py',
        'openai-agents', '${"a".repeat(40)}', 'detected'),
      ('${HELPER_AGENT}', '${PROJECT}', 5151, 'agents/helper', 'python', 'helper', 'agent.py',
        'openai-agents', '${"b".repeat(40)}', 'detected');
    insert into code_agent_links (code_agent_id, project_id, agent_key, source, confidence) values
      ('${SUPPORT_AGENT}', '${PROJECT}', 'support', 'name', 1),
      ('${HELPER_AGENT}', '${PROJECT}', 'helper', 'name', 1);
    insert into github_events (project_id, repository_id, delivery_id, type, occurred_at, sha, branch) values
      ('${PROJECT}', 4242, 'd1', 'push', '2026-11-01T00:00:00Z', '${"c".repeat(40)}', 'main');
    insert into trace_commits (project_id, trace_id, sha, source, confidence, repository_id) values
      ('${PROJECT}', 'c6', '${"d".repeat(40)}', 'inferred', 0.5, 4242),
      ('${PROJECT}', 'c7', '${"e".repeat(40)}', 'attribute', 1, 4242);
  `);
}
