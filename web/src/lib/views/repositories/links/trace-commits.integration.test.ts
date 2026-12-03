import assert from "node:assert/strict";
import { test } from "node:test";
import {
  ingestPropertyExport,
  propertyExport,
  testPropertyIngest,
} from "@/lib/ingest/properties/test-support";
import { PROJECT_ID, setupDb } from "@/lib/readings/trace-signals/signals/integration-support";
import { refreshTraceSummaries } from "@/lib/synthesis/traces/summary-refresh";
import { traceCommitOf, traceCommitStore } from "./store";
import { commitSha, recordTraceCommits } from "./trace-commits";

/**
 * From the SDK's `vcs.ref.head.revision` to a `trace_commits` row: the export goes through the
 * traces route and the summary sweep, then the drain step records the commit.
 */

const TRACE = "5b8efff798038103d269b633813fc60c";
const OTHER = "6c9f0008a9149214e37ac744924fd71d";
const SHA = "0123456789abcdef0123456789abcdef01234567";
// The export's spans start at 1794000000 s.
const NOW = new Date(1_794_000_000_000 + 60_000);

/** The shared property export with the commit on its resource, as the SDKs send it. */
function exportWithCommit(traceId: string, commit: string | null) {
  const body = propertyExport(traceId);
  if (commit) {
    body.resourceSpans[0].resource.attributes.push({
      key: "vcs.ref.head.revision",
      value: { stringValue: commit },
    });
  }
  return body;
}

async function setup() {
  const { client, db } = await setupDb();
  const ingest = testPropertyIngest(db);
  await ingestPropertyExport(db, exportWithCommit(TRACE, SHA), { properties: ingest.capture });
  await ingestPropertyExport(db, exportWithCommit(OTHER, null), { properties: ingest.capture });
  await refreshTraceSummaries({ visibilityLagMs: 0 }, db);
  await client.query(
    `insert into project_repositories (project_id, repository_id, full_name, installation_id, default_branch, linked_by)
     values ($1, 4242, 'acme/support-agent', 77, 'main', 'user_1')`,
    [PROJECT_ID],
  );
  return { client, db };
}

test("a trace sent with vcs.ref.head.revision gets its commit, source attribute, confidence 1", async () => {
  const { client, db } = await setup();
  const result = await recordTraceCommits({
    ...traceCommitStore(db),
    enabled: async () => true,
    now: () => NOW,
  });
  assert.deepEqual(result, { projects: 1, recorded: 1, inferred: 0 });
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
  });
  // The trace without the attribute has no commit.
  assert.equal(await traceCommitOf(PROJECT_ID, OTHER, db), null);
  // A second run records nothing new.
  const again = await recordTraceCommits({
    ...traceCommitStore(db),
    enabled: async () => true,
    now: () => NOW,
  });
  assert.equal(again.recorded, 0);
});

test("a project with the flag off gets no row", async () => {
  const { client, db } = await setup();
  const result = await recordTraceCommits({
    ...traceCommitStore(db),
    enabled: async () => false,
    now: () => NOW,
  });
  assert.deepEqual(result, { projects: 0, recorded: 0, inferred: 0 });
  const { rows } = await client.query("select * from trace_commits");
  assert.deepEqual(rows, []);
});

test("a manual commit is never replaced", async () => {
  const { client, db } = await setup();
  await client.query(
    `insert into trace_commits (project_id, trace_id, sha, source, confidence) values ($1, $2, 'fedcba9', 'manual', 1)`,
    [PROJECT_ID, TRACE],
  );
  await recordTraceCommits({ ...traceCommitStore(db), enabled: async () => true, now: () => NOW });
  assert.equal((await traceCommitOf(PROJECT_ID, TRACE, db))?.sha, "fedcba9");
});

const AGENT = "77777777-7777-4777-8777-777777777777";
const DEPLOYED = "d".repeat(40);
const PUSHED = "e".repeat(40);
// The export's traces start at 1794000000 s.
const BEFORE = (seconds: number) => new Date(1_794_000_000_000 - seconds * 1000).toISOString();

/** Links the traces' agent key to a code agent of the linked repository, with GitHub events. */
async function linkAgentWithEvents(
  client: Awaited<ReturnType<typeof setup>>["client"],
  events: Array<{ type: string; sha: string; at: string; conclusion?: string; branch?: string }>,
) {
  const { rows } = await client.query<{ agents: string[] }>(
    "select agents from otel_trace_summaries where trace_id = $1",
    [OTHER],
  );
  const agentKey = rows[0]?.agents[0];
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

const run = (db: Awaited<ReturnType<typeof setup>>["db"]) =>
  recordTraceCommits({ ...traceCommitStore(db), enabled: async () => true, now: () => NOW });

test("a trace without the attribute, after a successful deployment, gets it inferred under 1", async () => {
  const { client, db } = await setup();
  await linkAgentWithEvents(client, [
    { type: "push", sha: PUSHED, at: BEFORE(60) },
    { type: "deployment_status", sha: DEPLOYED, at: BEFORE(30), conclusion: "success" },
    { type: "deployment_status", sha: "f".repeat(40), at: BEFORE(10), conclusion: "failure" },
  ]);
  assert.deepEqual(await run(db), { projects: 1, recorded: 1, inferred: 1 });
  const commit = await traceCommitOf(PROJECT_ID, OTHER, db);
  assert.deepEqual(commit, {
    sha: DEPLOYED,
    source: "inferred",
    confidence: 0.7,
    repository: "acme/support-agent",
  });
  // The trace with the attribute keeps it: an attribute row is never replaced.
  assert.deepEqual(await traceCommitOf(PROJECT_ID, TRACE, db), {
    sha: SHA,
    source: "attribute",
    confidence: 1,
    repository: "acme/support-agent",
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
  await client.query(
    "create temp table one_trace as select * from otel_trace_summaries where trace_id = $1",
    [OTHER],
  );
  const columns = (
    await client.query<{ column_name: string }>(
      "select column_name from information_schema.columns where table_name = 'otel_trace_summaries' order by ordinal_position",
    )
  ).rows.map((row) => row.column_name);
  const values = columns.map((column) =>
    column === "trace_id"
      ? "lpad(g::text, 32, '0')"
      : column === "started_at"
        ? "started_at - interval '1 day'"
        : column === "updated_at"
          ? "updated_at - interval '1 minute'"
          : column,
  );
  await client.query(
    `insert into otel_trace_summaries (${columns.join(", ")}) select ${values.join(", ")} from one_trace, generate_series(1, 500) g`,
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
