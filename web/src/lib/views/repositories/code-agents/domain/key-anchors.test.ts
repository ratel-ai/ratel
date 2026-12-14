import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { findKeyAnchors, searchableKeys } from "./key-anchors";

const keys = (...pairs: [string, string?][]) =>
  pairs.map(([agentKey, caller]) => ({ agentKey, callers: caller ? [caller] : [] }));

describe("findKeyAnchors", () => {
  test("anchors each key on the file that defines it, not on a comment or a query", () => {
    const sources = new Map([
      [
        "web/src/jobs/schema.ts",
        // biome-ignore lint/suspicious/noTemplateCurlyInString: the source text of a SQL template.
        "// the `cluster_intents` job\nindex.where(sql`${t.kind} = 'cluster_intents'`);\n",
      ],
      [
        "web/src/intents/jobs.ts",
        'export const CLUSTER_INTENTS_JOB = "cluster_intents" as const;\n',
      ],
      ["web/src/intents/doc.ts", "/** The `cluster_intents` job. */\nexport {};\n"],
    ]);
    assert.deepEqual(findKeyAnchors(keys(["cluster_intents"]), sources), [
      { agentKey: "cluster_intents", path: "web/src/intents/jobs.ts" },
    ]);
  });

  test("a sub-agent key goes to the file nearest its caller's", () => {
    const sources = new Map([
      ["web/src/topics/queries.ts", 'export const ASSIGN_TOPICS_JOB_KIND = "assign_topics";\n'],
      [
        "web/src/console/checks.ts",
        'const a = { id: "topics_names", feature: "topics_names" };\nrun(textModel("topics_names"));\n',
      ],
      ["web/src/topics/job.ts", 'const text = textModel({ feature: "topics_names" });\n'],
    ]);
    assert.deepEqual(
      findKeyAnchors(keys(["assign_topics"], ["topics_names", "assign_topics"]), sources),
      [
        { agentKey: "assign_topics", path: "web/src/topics/queries.ts" },
        { agentKey: "topics_names", path: "web/src/topics/job.ts" },
      ],
    );
  });

  test("a caller key with two definitions goes to the one nearest its sub-agent", () => {
    const sources = new Map([
      ["web/src/a-ingest/events.ts", 'export const EVENT = "agent_run";\n'],
      ["web/src/agents/threads/store.ts", 'export const AGENT_RUN_JOB = "agent_run";\n'],
      ["web/src/agents/runtime/job.ts", 'track({ feature: "project_agent" });\n'],
    ]);
    const found = findKeyAnchors(keys(["agent_run"], ["project_agent", "agent_run"]), sources);
    assert.deepEqual(found, [
      { agentKey: "agent_run", path: "web/src/agents/threads/store.ts" },
      { agentKey: "project_agent", path: "web/src/agents/runtime/job.ts" },
    ]);
  });

  test("a sub-agent's property next to its caller wins over a constant across the app", () => {
    const sources = new Map([
      [
        "web/src/lib/readings/trace-signals/workflows/label-job.ts",
        'export const LABEL_WORKFLOWS_JOB_KIND = "label_workflows";\ntrack({ feature: "workflow_label" });\n',
      ],
      ["web/src/lib/console/settings/models.ts", 'const TEXT_FEATURE = "workflow_label";\n'],
    ]);
    assert.deepEqual(
      findKeyAnchors(keys(["label_workflows"], ["workflow_label", "label_workflows"]), sources)[1],
      {
        agentKey: "workflow_label",
        path: "web/src/lib/readings/trace-signals/workflows/label-job.ts",
      },
    );
  });

  test("a key inside a longer string is no hit: a fixture's source text, a template", () => {
    const sources = new Map([
      ["web/src/a/fixtures-like.ts", "const SOURCE = 'export const JOB = \"agent_run\";';\n"],
      ["web/src/b/query.ts", "const q = `kind = 'agent_run'`;\n"],
      ["web/src/c/store.ts", 'track({ kind: "agent_run" });\n'],
    ]);
    assert.deepEqual(findKeyAnchors(keys(["agent_run"]), sources), [
      { agentKey: "agent_run", path: "web/src/c/store.ts" },
    ]);
  });

  test("a JSX prop is no declaration: the constant wins over a badge that shows the key", () => {
    const sources = new Map([
      [
        "web/src/a/Badge.tsx",
        'export const Badge = () => (\n  <Pill\n    kind="agent_run"\n  />\n);\nconst B = () => <Pill\n    kind="agent_run" />;\n',
      ],
      ["web/src/b/store.ts", 'export const AGENT_RUN_JOB = "agent_run";\n'],
    ]);
    assert.deepEqual(findKeyAnchors(keys(["agent_run"]), sources), [
      { agentKey: "agent_run", path: "web/src/b/store.ts" },
    ]);
  });

  test("a key the code never writes as a string has no anchor", () => {
    const sources = new Map([["src/a.ts", "const agent_run = 1; // agent_run\n"]]);
    assert.deepEqual(findKeyAnchors(keys(["agent_run"]), sources), []);
  });

  test("matches the exact string only: a longer key is no match", () => {
    const sources = new Map([["src/a.ts", 'const A = "draft_fix_v2";\n']]);
    assert.deepEqual(findKeyAnchors(keys(["draft_fix"]), sources), []);
  });

  test("reads Python strings and comments", () => {
    const sources = new Map([
      ["svc/notes.py", "# triage runs here\n"],
      ["svc/agent.py", 'agent = Agent(name="triage")\n'],
    ]);
    assert.deepEqual(findKeyAnchors(keys(["triage"]), sources), [
      { agentKey: "triage", path: "svc/agent.py" },
    ]);
  });
});

describe("searchableKeys", () => {
  test("leaves out keys too generic to search: short ones and noise words", () => {
    assert.deepEqual(
      searchableKeys(keys(["ai"], ["agent"], ["app"], ["cluster_intents"], ["Support Bot"])).map(
        (key) => key.agentKey,
      ),
      ["cluster_intents", "Support Bot"],
    );
  });
});
