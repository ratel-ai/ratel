import assert from "node:assert/strict";
import { test } from "node:test";
import {
  ingestPropertyExport,
  propertyExport,
  testPropertyIngest,
} from "@/lib/ingest/properties/test-support";
import { ch, chRows, fromChDateTime } from "@/lib/platform/clickhouse/read-sql";
import { seedTraceSummaries } from "@/lib/platform/clickhouse/seed/test-support";
import { testProcessClickHouse } from "@/lib/platform/clickhouse/test-support";
import { PROJECT_ID, setupDb } from "@/lib/readings/trace-signals/signals/integration-support";
import { onClickHouseStage } from "@/lib/synthesis/traces/clickhouse-stage";
import {
  recomputeTraceSummaries,
  type TraceSummaryExecutor,
} from "@/lib/synthesis/traces/summary-refresh";
import type { RepositoryTag } from "./release-tags";
import { traceCommitOf, traceCommitStore } from "./store";
import { commitSha, type LinkedRepository, recordTraceCommits } from "./trace-commits";

/**
 * From the SDK's `vcs.ref.head.revision` to a `trace_commits` row: the export goes through the
 * traces route, the summaries are built as the sweep builds them (the sweep itself skips spans
 * received in the last minute), then the drain step records the commit.
 */

const TRACE = "5b8efff798038103d269b633813fc60c";
const OTHER = "6c9f0008a9149214e37ac744924fd71d";
const SHA = "0123456789abcdef0123456789abcdef01234567";
// The export's spans start at 1794000000 s.
const NOW = new Date(1_794_000_000_000 + 60_000);

/** What the resource of a trace sends besides the commit. */
type Release = { version?: string | null; namespace?: string };

/**
 * The shared property export (`service.name=support-app`) with the commit on its resource, as the
 * SDKs send it, and the release: no `service.version` unless `release.version` is given.
 */
function exportWithCommit(traceId: string, commit: string | null, release: Release = {}) {
  const body = propertyExport(traceId);
  const resource = body.resourceSpans[0].resource;
  resource.attributes = resource.attributes.filter((attr) => attr.key !== "service.version");
  if (release.version) {
    resource.attributes.push({ key: "service.version", value: { stringValue: release.version } });
  }
  if (release.namespace) {
    resource.attributes.push({
      key: "service.namespace",
      value: { stringValue: release.namespace },
    });
  }
  if (commit) {
    body.resourceSpans[0].resource.attributes.push({
      key: "vcs.ref.head.revision",
      value: { stringValue: commit },
    });
  }
  return body;
}

/** TRACE sends the commit (and version 1.2.3); OTHER sends no commit, and `other` as release. */
async function setup(other: Release = {}) {
  const { client, db } = await setupDb();
  const ingest = testPropertyIngest(db);
  await ingestPropertyExport(db, exportWithCommit(TRACE, SHA, { version: "1.2.3" }), {
    properties: ingest.capture,
  });
  await ingestPropertyExport(db, exportWithCommit(OTHER, null, other), {
    properties: ingest.capture,
  });
  const keys = [TRACE, OTHER].map((traceId) => ({ projectId: PROJECT_ID, traceId }));
  await onClickHouseStage(db as never, keys, (tx: TraceSummaryExecutor) =>
    recomputeTraceSummaries(tx, keys),
  );
  await client.query(
    `insert into project_repositories (project_id, repository_id, full_name, installation_id, default_branch, linked_by)
     values ($1, 4242, 'acme/support-agent', 77, 'main', 'user_1')`,
    [PROJECT_ID],
  );
  return { client, db };
}

const run = (
  db: Awaited<ReturnType<typeof setup>>["db"],
  tags: (repository: LinkedRepository) => Promise<RepositoryTag[]> = async () => [],
  commit: (repository: LinkedRepository, sha: string) => Promise<string | null> = async () => null,
) =>
  recordTraceCommits({
    ...traceCommitStore(db),
    tags,
    commit,
    now: () => NOW,
  });

test("shape A: a trace sent with vcs.ref.head.revision on its resource gets its commit, source attribute, confidence 1", async () => {
  const { client, db } = await setup();
  const result = await recordTraceCommits({
    ...traceCommitStore(db),
    tags: async () => [],
    commit: async () => null,
    now: () => NOW,
  });
  assert.deepEqual(result, { projects: 1, recorded: 1, tagged: 0, inferred: 0 });
  const { rows } = await client.query(
    "select trace_id, sha, source, confidence, repository_id from trace_commits",
  );
  assert.deepEqual(rows, [
    { trace_id: TRACE, sha: SHA, source: "attribute", confidence: 1, repository_id: 4242 },
  ]);
  assert.deepEqual(await traceCommitOf(PROJECT_ID, TRACE, db), {
    sha: SHA,
    source: "attribute",
    confidence: 1,
    repository: "acme/support-agent",
    ref: null,
  });
  // The trace without the attribute has no commit.
  assert.equal(await traceCommitOf(PROJECT_ID, OTHER, db), null);
  // A second run records nothing new.
  const again = await recordTraceCommits({
    ...traceCommitStore(db),
    tags: async () => [],
    commit: async () => null,
    now: () => NOW,
  });
  assert.equal(again.recorded, 0);
});

test("a manual commit is never replaced", async () => {
  const { client, db } = await setup();
  await client.query(
    `insert into trace_commits (project_id, trace_id, sha, source, confidence) values ($1, $2, 'fedcba9', 'manual', 1)`,
    [PROJECT_ID, TRACE],
  );
  await run(db);
  assert.equal((await traceCommitOf(PROJECT_ID, TRACE, db))?.sha, "fedcba9");
});

const AGENT = "77777777-7777-4777-8777-777777777777";
const DEPLOYED = "d".repeat(40);
const PUSHED = "e".repeat(40);
// The export's traces start at 1794000000 s.
const BEFORE = (seconds: number) => new Date(1_794_000_000_000 - seconds * 1000).toISOString();

/** OTHER's summary in ClickHouse. */
async function otherSummary() {
  const [row] = await chRows<{ agents: string[]; started: string }>(
    testProcessClickHouse()!.client,
    ch`SELECT agents, toString(started_at) AS started FROM traces FINAL
      WHERE project_id = ${PROJECT_ID} AND trace_id = ${OTHER}`,
  );
  assert.ok(row, "OTHER has a summary");
  return row;
}

/** Links the traces' agent key to a code agent of the linked repository, with GitHub events. */
async function linkAgentWithEvents(
  client: Awaited<ReturnType<typeof setup>>["client"],
  events: Array<{ type: string; sha: string; at: string; conclusion?: string; branch?: string }>,
) {
  const agentKey = (await otherSummary()).agents[0];
  assert.ok(agentKey, "the trace has an agent key");
  await client.query(
    `insert into code_agents (id, project_id, repository_id, folder, language, name, entry_point, framework, detected_at_sha, status)
     values ($1, $2, 4242, '', 'python', 'support', 'agent.py', 'openai-agents', $3, 'detected')`,
    [AGENT, PROJECT_ID, SHA],
  );
  await client.query(
    `insert into code_agent_links (code_agent_id, project_id, agent_key, source, confidence) values ($1, $2, $3, 'name', 0.9)`,
    [AGENT, PROJECT_ID, agentKey],
  );
  for (const [index, event] of events.entries()) {
    await client.query(
      `insert into github_events (project_id, repository_id, delivery_id, type, sha, branch, conclusion, environment, occurred_at)
       values ($1, 4242, $2, $3, $4, $5, $6, 'production', $7)`,
      [
        PROJECT_ID,
        `delivery-${index}`,
        event.type,
        event.sha,
        event.branch ?? "main",
        event.conclusion ?? null,
        event.at,
      ],
    );
  }
}

test("shape C: a trace with no version, after a successful deployment, gets that deployment's commit", async () => {
  const { client, db } = await setup();
  await linkAgentWithEvents(client, [
    { type: "push", sha: PUSHED, at: BEFORE(60) },
    { type: "deployment_status", sha: DEPLOYED, at: BEFORE(30), conclusion: "success" },
    { type: "deployment_status", sha: "f".repeat(40), at: BEFORE(10), conclusion: "failure" },
  ]);
  assert.deepEqual(await run(db), { projects: 1, recorded: 1, tagged: 0, inferred: 1 });
  const commit = await traceCommitOf(PROJECT_ID, OTHER, db);
  // A deployment GitHub reported, not a guess from the time.
  assert.deepEqual(commit, {
    sha: DEPLOYED,
    source: "deployment",
    confidence: 0.7,
    repository: "acme/support-agent",
    ref: null,
  });
  // The trace with the attribute keeps it: an attribute row is never replaced.
  assert.deepEqual(await traceCommitOf(PROJECT_ID, TRACE, db), {
    sha: SHA,
    source: "attribute",
    confidence: 1,
    repository: "acme/support-agent",
    ref: null,
  });
  // A second run infers nothing again.
  assert.equal((await run(db)).inferred, 0);
});

test("with only a push to the default branch before the trace, the push's commit at 0.4", async () => {
  const { client, db } = await setup();
  await linkAgentWithEvents(client, [
    { type: "push", sha: PUSHED, at: BEFORE(60) },
    { type: "push", sha: "c".repeat(40), at: BEFORE(30), branch: "feature/x" },
    { type: "deployment_status", sha: DEPLOYED, at: BEFORE(-30), conclusion: "success" },
  ]);
  await run(db);
  const commit = await traceCommitOf(PROJECT_ID, OTHER, db);
  // A push is only a guess from the time.
  assert.deepEqual([commit?.sha, commit?.source, commit?.confidence], [PUSHED, "inferred", 0.4]);
});

test("an inferred commit gives way to the attribute, never the reverse", async () => {
  const { client, db } = await setup();
  await linkAgentWithEvents(client, [
    { type: "deployment_status", sha: DEPLOYED, at: BEFORE(30), conclusion: "success" },
  ]);
  await client.query(
    `insert into trace_commits (project_id, trace_id, sha, source, confidence) values ($1, $2, $3, 'inferred', 0.4)`,
    [PROJECT_ID, TRACE, PUSHED],
  );
  await run(db);
  const commit = await traceCommitOf(PROJECT_ID, TRACE, db);
  assert.deepEqual([commit?.sha, commit?.source], [SHA, "attribute"]);
});

test("with nothing before the trace, no commit is inferred", async () => {
  const { client, db } = await setup();
  await linkAgentWithEvents(client, [
    { type: "deployment_status", sha: DEPLOYED, at: BEFORE(-30), conclusion: "success" },
  ]);
  assert.equal((await run(db)).inferred, 0);
  assert.equal(await traceCommitOf(PROJECT_ID, OTHER, db), null);
});

test("500 older traces with nothing before them do not keep a newer trace from its commit", async () => {
  const { client, db } = await setup();
  await linkAgentWithEvents(client, [{ type: "push", sha: PUSHED, at: BEFORE(60) }]);
  // 500 traces of the same agent key, written earlier, that started a day before any event.
  const other = await otherSummary();
  const startedAt = new Date(fromChDateTime(other.started).getTime() - 86_400_000);
  const updatedAt = new Date(Date.now() - 60_000);
  await seedTraceSummaries(
    Array.from({ length: 500 }, (_, index) => ({
      projectId: PROJECT_ID,
      traceId: String(index + 1).padStart(32, "0"),
      startedAt,
      updatedAt,
      durationMs: 1,
      hasError: false,
      inputTokens: 0,
      outputTokens: 0,
      costUsd: "0",
      agents: other.agents,
      spansMaxReceivedAt: startedAt,
    })),
  );
  await run(db);
  const commit = await traceCommitOf(PROJECT_ID, OTHER, db);
  assert.deepEqual([commit?.sha, commit?.confidence], [PUSHED, 0.4]);
});

test("a trace with no environment takes no deployment of another branch (a preview)", async () => {
  const { client, db } = await setup();
  await linkAgentWithEvents(client, [
    { type: "push", sha: PUSHED, at: BEFORE(60) },
    {
      type: "deployment_status",
      sha: DEPLOYED,
      at: BEFORE(30),
      conclusion: "success",
      branch: "feature/x",
    },
  ]);
  await run(db);
  const commit = await traceCommitOf(PROJECT_ID, OTHER, db);
  assert.deepEqual([commit?.sha, commit?.confidence], [PUSHED, 0.4]);
});

test("only 7 to 40 hex characters name a commit", () => {
  assert.equal(commitSha(" ABCDEF1 "), "abcdef1");
  assert.equal(commitSha(SHA), SHA);
  assert.equal(commitSha("abc123"), null);
  assert.equal(commitSha("main"), null);
  assert.equal(commitSha(`${SHA}0`), null);
});

const TAGGED = "1".repeat(40);
const OTHER_TAGGED = "2".repeat(40);
/** The shared export sends `service.name=support-app`, `service.version=1.2.3`. */
const SUPPORT_TAGS: RepositoryTag[] = [
  { name: "v1.2.4-mac", sha: "3".repeat(40) },
  { name: "v1.2.3-mac", sha: TAGGED },
  { name: "v1.2.2-mac", sha: "4".repeat(40) },
];

test("shape B: a trace with service.version and no attribute gets the commit of its release tag", async () => {
  const { db } = await setup({ version: "1.2.3" });
  const read: LinkedRepository[] = [];
  const result = await run(db, async (repository) => {
    read.push(repository);
    return SUPPORT_TAGS;
  });
  assert.deepEqual(result, { projects: 1, recorded: 1, tagged: 1, inferred: 0 });
  assert.deepEqual(await traceCommitOf(PROJECT_ID, OTHER, db), {
    sha: TAGGED,
    source: "release_tag",
    confidence: 0.95,
    repository: "acme/support-agent",
    ref: "v1.2.3-mac",
  });
  // The attribute stays: the SDK's sha beats a tag.
  assert.equal((await traceCommitOf(PROJECT_ID, TRACE, db))?.source, "attribute");
  assert.deepEqual(read, [
    { repositoryId: 4242, installationId: 77, fullName: "acme/support-agent", agentKeys: [] },
  ]);
  // A second run records nothing again.
  assert.equal((await run(db, async () => SUPPORT_TAGS)).tagged, 0);
});

test("a release tag replaces a deployment commit, and an attribute replaces a release tag", async () => {
  const { client, db } = await setup({ version: "1.2.3" });
  await client.query(
    `insert into trace_commits (project_id, trace_id, sha, source, confidence) values
       ($1, $2, $3, 'deployment', 0.8), ($1, $4, $5, 'release_tag', 0.95)`,
    [PROJECT_ID, OTHER, PUSHED, TRACE, OTHER_TAGGED],
  );
  await run(db, async () => SUPPORT_TAGS);
  const other = await traceCommitOf(PROJECT_ID, OTHER, db);
  assert.deepEqual([other?.sha, other?.source], [TAGGED, "release_tag"]);
  const trace = await traceCommitOf(PROJECT_ID, TRACE, db);
  assert.deepEqual([trace?.sha, trace?.source, trace?.ref], [SHA, "attribute", null]);
});

test("a release tag never replaces a manual commit", async () => {
  const { client, db } = await setup({ version: "1.2.3" });
  await client.query(
    `insert into trace_commits (project_id, trace_id, sha, source, confidence) values ($1, $2, 'fedcba9', 'manual', 1)`,
    [PROJECT_ID, OTHER],
  );
  await run(db, async () => SUPPORT_TAGS);
  assert.equal((await traceCommitOf(PROJECT_ID, OTHER, db))?.sha, "fedcba9");
});

test("shape D: a version that no tag names leaves the commit unknown, never a time guess", async () => {
  const { client, db } = await setup({ version: "1.2.3" });
  await linkAgentWithEvents(client, [
    { type: "push", sha: PUSHED, at: BEFORE(60) },
    { type: "deployment_status", sha: DEPLOYED, at: BEFORE(30), conclusion: "success" },
  ]);
  const result = await run(db, async () => [{ name: "v9.9.9", sha: TAGGED }]);
  assert.deepEqual([result.tagged, result.inferred], [0, 0]);
  assert.equal(await traceCommitOf(PROJECT_ID, OTHER, db), null);
});

test("a version that is no release (latest) still gets the time-based guess", async () => {
  const { client, db } = await setup({ version: "latest" });
  await linkAgentWithEvents(client, [{ type: "push", sha: PUSHED, at: BEFORE(60) }]);
  const result = await run(db, async () => SUPPORT_TAGS);
  assert.deepEqual([result.tagged, result.inferred], [0, 1]);
  assert.equal((await traceCommitOf(PROJECT_ID, OTHER, db))?.source, "inferred");
});

test("shape B, monorepo: the service name or namespace picks its own prefixed tag", async () => {
  const tags = async (): Promise<RepositoryTag[]> => [
    { name: "billing@1.2.3", sha: OTHER_TAGGED },
    { name: "support-app@1.2.3", sha: TAGGED },
    { name: "acme@1.2.4", sha: PUSHED },
  ];
  const byName = await setup({ version: "1.2.3" });
  await run(byName.db, tags);
  const named = await traceCommitOf(PROJECT_ID, OTHER, byName.db);
  assert.deepEqual(
    [named?.sha, named?.confidence, named?.ref],
    [TAGGED, 0.95, "support-app@1.2.3"],
  );

  const byNamespace = await setup({ version: "1.2.4", namespace: "acme" });
  await run(byNamespace.db, tags);
  const spaced = await traceCommitOf(PROJECT_ID, OTHER, byNamespace.db);
  assert.deepEqual([spaced?.sha, spaced?.confidence, spaced?.ref], [PUSHED, 0.95, "acme@1.2.4"]);
});

test("a version that is a sha the repository has gives that commit; an unknown sha, none", async () => {
  const known = await setup({ version: TAGGED.slice(0, 7) });
  const lookups: string[] = [];
  await run(known.db, undefined, async (_, sha) => {
    lookups.push(sha);
    return sha === TAGGED.slice(0, 7) ? TAGGED : null;
  });
  assert.deepEqual(lookups, [TAGGED.slice(0, 7)]);
  assert.deepEqual(await traceCommitOf(PROJECT_ID, OTHER, known.db), {
    sha: TAGGED,
    source: "attribute",
    confidence: 0.95,
    repository: "acme/support-agent",
    ref: "service.version",
  });

  const unknown = await setup({ version: "abcdef0" });
  await linkAgentWithEvents(unknown.client, [{ type: "push", sha: PUSHED, at: BEFORE(60) }]);
  const result = await run(unknown.db);
  assert.deepEqual([result.tagged, result.inferred], [0, 0]);
  assert.equal(await traceCommitOf(PROJECT_ID, OTHER, unknown.db), null);
});

test("the release tag wins over the time-based guess in the same run", async () => {
  const { client, db } = await setup({ version: "1.2.3" });
  await linkAgentWithEvents(client, [{ type: "push", sha: PUSHED, at: BEFORE(60) }]);
  const result = await run(db, async () => SUPPORT_TAGS);
  assert.deepEqual([result.tagged, result.inferred], [1, 0]);
  assert.equal((await traceCommitOf(PROJECT_ID, OTHER, db))?.sha, TAGGED);
});

test("with two linked repositories, the one of the trace's code agent gives the tag", async () => {
  const { client, db } = await setup({ version: "1.2.3" });
  await client.query(
    `insert into project_repositories (project_id, repository_id, full_name, installation_id, default_branch, linked_by)
     values ($1, 5353, 'acme/other', 77, 'main', 'user_1')`,
    [PROJECT_ID],
  );
  const byRepository = (repository: LinkedRepository): Promise<RepositoryTag[]> =>
    Promise.resolve([
      { name: "v1.2.3", sha: repository.repositoryId === 4242 ? TAGGED : OTHER_TAGGED },
    ]);
  // No code agent: two repositories name the version on two commits, so no match.
  assert.equal((await run(db, byRepository)).tagged, 0);
  await linkAgentWithEvents(client, []);
  await run(db, byRepository);
  assert.deepEqual(
    [
      (await traceCommitOf(PROJECT_ID, OTHER, db))?.sha,
      (await traceCommitOf(PROJECT_ID, OTHER, db))?.repository,
    ],
    [TAGGED, "acme/support-agent"],
  );
});

test("a repository linked without an installation is never read", async () => {
  const { client, db } = await setup({ version: "1.2.3" });
  await client.query("update project_repositories set installation_id = null");
  let reads = 0;
  await run(db, async () => {
    reads++;
    return SUPPORT_TAGS;
  });
  assert.equal(reads, 0);
});
