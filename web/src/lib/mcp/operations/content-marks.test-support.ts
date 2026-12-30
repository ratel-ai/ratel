import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import { LOCAL_ORGANIZATION_ID } from "@/lib/adapters/oss/session";
import { seedSiteCopilotAgent } from "@/lib/agents/demo/site-copilot";
import {
  createSeedKey,
  seedSiteCopilot,
  sendSeedTraces,
} from "@/lib/console/seed/site-copilot-seed";
import { drainProjectJobs } from "@/lib/jobs/store";
import { seedLogs, seedTraceEvents } from "@/lib/platform/clickhouse/seed/test-support";
import { testProcessClickHouse } from "@/lib/platform/clickhouse/test-support";
import type { getDb } from "@/lib/platform/db/client";
import { sessionReplaySettings } from "@/lib/views/session-replay/schema";

/**
 * A project with one synthetic marker in each place that stores captured text, or text that a model
 * wrote from it. The sample project goes through ingest and the readings, then each column below gets
 * its marker: `zqmark` and the name of the place.
 */

export const ORG = LOCAL_ORGANIZATION_ID;
export const MARKER = /zqmark[a-z0-9_.]*/gi;
const mark = (place: string) => `zqmark.${place}`;

export const TRACE = "c0de".repeat(8);
export const ROOT_SPAN = "a".repeat(16);
export const TOOL_SPAN = "b".repeat(16);
export const SESSION = "marked-session";
export const SELECTION = "marked-selection";
export const EXPERIMENT = "marked-experiment";
export const SEARCH_EVENT = randomUUID();
export const INCIDENT = randomUUID();

const SEARCH_JOBS = ["cluster_intents", "categorize_queries", "fold_intent_graph"];

/** The columns of words, by table. A table with no row gets one. */
const COLUMNS: Readonly<Record<string, readonly string[]>> = {
  agent_cards: ["title", "summary", "why", "feedback", "failure"],
  agent_memory_items: ["content"],
  agent_threads: ["title", "last_error"],
  agent_requests: ["error"],
  agent_approvals: ["error"],
  agent_routines: ["name", "description", "instructions"],
  alert_incident_investigations: ["summary", "error"],
  alert_incidents: [],
  alert_rules: ["last_error"],
  ask_requests: ["words"],
  fix_requests: ["question", "input"],
  fix_shipments: ["notes"],
  intent_clusters: ["label", "llm_label", "llm_action", "llm_object"],
  intent_graph_clusters: ["label", "label_override"],
  jobs: ["error"],
  lineage_links: ["source_label"],
  match_quality_labels: ["query"],
  match_quality_proposals: [
    "proposed_searchable",
    "current_searchable",
    "rationale",
    "previous_override",
  ],
  match_quality_runs: ["diagnosis", "error"],
  match_quality_eval_items: ["query"],
  model_failures: ["message"],
  prompt_edit_proposals: ["base_text", "candidate_text", "summary"],
  query_intent_occurrences: ["query"],
  query_intents: ["normalized_text", "text", "member_text"],
  sandbox_builds: ["log"],
  sandbox_runs: ["logs", "reason"],
  session_issue_findings: ["problem", "cause", "check_question"],
  session_issue_proposals: ["title", "problem", "question"],
  eval_trials: ["reason"],
  fix_eval_runs: ["error"],
  task_eval_runs: ["error"],
  repository_commits: ["reason"],
  pull_request_checks: ["reason"],
  sandbox_versions: ["reason"],
  ingest_batches: ["error"],
  task_eval_cases: ["criteria", "test_name", "test_ask"],
  tool_craft_runs: ["error"],
  tool_explorer_runs: ["error"],
  tool_craft_proposals: ["rationale", "details", "expected_effect", "migration_notes"],
  trace_hallucinations: ["evidence"],
  trace_self_corrections: ["phrase"],
  trace_session_issues: ["error_template"],
  trace_signal_runs: ["error"],
  trace_task_outcomes: ["answer", "reason"],
  trace_topics: ["name", "description"],
  trace_workflow_labels: ["name", "description"],
  runtime_catalog_entries: ["searchable_description_override"],
};

/** Values that a row needs to pass the checks of its table, and to be found by the readers. */
const ROWS: Readonly<Record<string, Readonly<Record<string, unknown>>>> = {
  agent_routines: { organization_id: ORG, kind: "schedule", origin: "agent", budget_usd: 1 },
  alert_incident_investigations: { status: "done", incident_id: INCIDENT },
  alert_incidents: {
    id: INCIDENT,
    query: {
      version: 1,
      kind: "metric",
      measures: [{ measure: "trace_count", aggregation: "count" }],
    },
    operator: "above",
    window_minutes: 60,
  },
  alert_rules: {
    name: "Marked",
    query: { version: 1, kind: "rql", text: "select count(*) from traces" },
    operator: "above",
    window_minutes: 60,
    state: "ok",
    enabled: true,
  },
  ingest_batches: { signal: "traces", status: "failed" },
  task_eval_runs: { kind: "simulation", status: "failed" },
  match_quality_eval_items: { target_entry_id: "find_drawing", target_source: "judge" },
  fix_requests: { decision: "approve", fix_id: "session:marked", fix_key: "marked" },
  lineage_links: {
    stage: "ship",
    kind: "shipment",
    source_stage: "improve",
    source_kind: "fix",
    source_id: "session:marked",
  },
  match_quality_labels: { source: "judge" },
  match_quality_runs: { status: "completed", trigger: "manual", experiment_name: EXPERIMENT },
  prompt_edit_proposals: { target: "catalog" },
  sandbox_builds: { state: "failed", trigger: "manual" },
  sandbox_runs: {
    status: "failed",
    timeout_s: 60,
    run_input: { ask: mark("sandbox_runs.run_input") },
    response: { output: mark("sandbox_runs.response") },
  },
  session_issue_findings: { verdict: "real" },
  trace_session_issues: {
    kind: "error_group",
    severity: "high",
    occurrences: 9,
    calls: 9,
    sessions: 9,
    window_days: 30,
    error_key: "marked",
  },
};

export interface Marked {
  projectId: string;
  /** The rows that the params of the calls name. */
  id(table: string, column?: string, where?: string): Promise<string>;
  /** The content reading of the project, as an admin sets it in Settings. */
  setContentReading(on: boolean): Promise<void>;
}

export async function markedProject(client: PGlite, db: ReturnType<typeof getDb>): Promise<Marked> {
  await client.exec(
    `insert into organizations (id, name, slug) values ('${ORG}', 'Acme', 'acme') on conflict do nothing`,
  );
  const { projectId } = await seedSiteCopilot({ organizationId: ORG, turns: 60, seed: 7 }, db);
  await seedSiteCopilotAgent({ projectId, organizationId: ORG }, db);
  await sendSeedTraces(
    await createSeedKey(projectId, db, "marked"),
    otlp(Date.now() - 600_000),
    db,
  );
  await seedRuntime(projectId);
  await markSample(client);
  // The turns, then the readings that they ask for. The jobs of searches need a model.
  for (let round = 0; round < 4; round++)
    await drainProjectJobs(projectId, undefined, { kinds: { except: SEARCH_JOBS } });
  await markColumns(client, projectId);
  await markDocuments(client);
  return {
    projectId,
    async id(table, column = "id", where = "true") {
      const { rows } = await client.query<{ id: string }>(
        `select ${column}::text as id from ${table} where ${where} limit 1`,
      );
      if (!rows[0]) throw new Error(`no row of ${table} where ${where}`);
      return rows[0].id;
    },
    async setContentReading(on) {
      await db
        .insert(sessionReplaySettings)
        .values({ projectId, readContent: on })
        .onConflictDoUpdate({
          target: sessionReplaySettings.projectId,
          set: { readContent: on },
        });
    },
  };
}

/** The words of the sample's own calls and events, before the readings read them. */
async function markSample(client: PGlite): Promise<void> {
  // `"text":"` or `"content":"` opens the text of a message, also where the JSON is a text inside JSON.
  await client.query(
    `update events set payload = regexp_replace(payload::text, $1, $2, 'g')::jsonb
     where trace_id is distinct from '${TRACE}'`,
    [String.raw`((?:content|text)\\*": ?\\*")`, String.raw`\1${mark("sample.message")} `],
  );
  const clickhouse = testProcessClickHouse();
  if (!clickhouse) throw new Error("no ClickHouse of the test process");
  const marked = (column: string, place: string) =>
    `${column} = if(${column} IS NULL, NULL, concat('${mark(place)} ', ${column}))`;
  await clickhouse.client.command({
    query: `ALTER TABLE trace_events
      UPDATE ${marked("error_message", "sample.error")}, ${marked("query", "sample.query")}
      WHERE id != '${SEARCH_EVENT}'`,
    clickhouse_settings: { mutations_sync: "2" },
  });
}

/** Each column, in the rows that the pipeline made or in one new row. */
async function markColumns(client: PGlite, projectId: string): Promise<void> {
  // The rows stand alone: no foreign key is checked while they are made.
  await client.exec("set session_replication_role = replica");
  for (const [table, columns] of Object.entries(COLUMNS)) {
    const { rows } = await client.query<{ n: number }>(`select count(*)::int as n from ${table}`);
    if (rows[0]?.n === 0) await insertRow(client, table, projectId);
    const sets = columns.map(
      (column) => `${column} = '${mark(`${table}.${column}`)} ' || coalesce(${column}, '')`,
    );
    if (sets.length > 0) await client.exec(`update ${table} set ${sets.join(", ")}`);
  }
  // Every ask is of the one intent, and every label is of a task that ran.
  await client.exec(
    `update trace_turn_topics set topic_id = 'marked', verdict = 'topic';
     update trace_workflow_labels set workflow_id =
       (select workflow_id from trace_turns where workflow_id is not null limit 1)`,
  );
  await client.exec("set session_replication_role = origin");
}

/** One row with a plain value in each column that needs one. */
async function insertRow(client: PGlite, table: string, projectId: string): Promise<void> {
  const { rows } = await client.query<{ name: string; type: string }>(
    `select column_name as name, udt_name as type from information_schema.columns
     where table_schema = 'public' and table_name = $1 and is_nullable = 'NO' and column_default is null`,
    [table],
  );
  const plain = (type: string): unknown => {
    if (type === "uuid") return randomUUID();
    if (type === "timestamptz") return new Date(Date.now() - 600_000).toISOString();
    if (type === "jsonb") return "{}";
    if (type === "bool") return false;
    if (type === "bytea") return new Uint8Array(1);
    if (type === "text") return "marked";
    return type.startsWith("_") ? "{}" : 1;
  };
  const values: Record<string, unknown> = Object.fromEntries(
    rows.map(({ name, type }) => [name, name === "project_id" ? projectId : plain(type)]),
  );
  for (const [name, value] of Object.entries(ROWS[table] ?? {}))
    values[name] = typeof value === "object" ? JSON.stringify(value) : value;
  const names = Object.keys(values);
  await client.query(
    `insert into ${table} (${names.join(", ")}) values (${names.map((_, i) => `$${i + 1}`).join(", ")})`,
    Object.values(values),
  );
}

/** The words inside stored documents. */
async function markDocuments(client: PGlite): Promise<void> {
  await client.exec(
    `update agent_messages set parts = regexp_replace(parts::text, '"text": "', '"text": "${mark("agent_messages.parts")} ', 'g')::jsonb`,
  );
}

/** What an SDK and an exporter send beside the spans: a search, a failed call, a log record. */
async function seedRuntime(projectId: string): Promise<void> {
  const at = new Date(Date.now() - 600_000);
  const event = {
    projectId,
    schemaVersion: 1,
    sessionId: SESSION,
    ingestSource: "runtime" as const,
    traceId: TRACE,
    occurredAt: at,
    receivedAt: at,
    sourceId: "marked-agent",
  };
  await seedTraceEvents([
    {
      ...event,
      id: SEARCH_EVENT,
      eventId: SEARCH_EVENT,
      type: "search",
      query: mark("trace_events.query"),
      searchId: SELECTION,
      payload: { query: mark("trace_events.payload") },
      hits: [{ rank: 1, targetType: "tool", targetId: "find_drawing" }],
    } as never,
    {
      ...event,
      id: randomUUID(),
      type: "invoke_error",
      toolId: "find_drawing",
      errorMessage: mark("trace_events.error_message"),
      payload: { error: mark("trace_events.payload_error") },
    } as never,
  ]);
  const log = {
    projectId,
    traceId: TRACE,
    spanId: TOOL_SPAN,
    time: at,
    observedTime: at,
    occurredAt: at,
    receivedAt: at,
    body: mark("logs.body"),
    experimentName: EXPERIMENT,
    experimentArm: "ratel",
    experimentSelectionId: SELECTION,
    experimentAttrs: {
      "ratel.experiment.arm": "ratel",
      "ratel.experiment.query": mark("logs.experiment_query"),
      "ratel.experiment.result_attrs": mark("logs.experiment_result"),
    },
    attributes: { "gen_ai.input.messages": mark("logs.attributes") },
  };
  await seedLogs(
    ["ratel.experiment.selection", "ratel.experiment.results"].map(
      (eventName) => ({ ...log, id: randomUUID(), eventName }) as never,
    ),
  );
}

/** One trace with a marker in each content attribute, as an exporter with capture on sends it. */
function otlp(startMs: number): object {
  const ns = (offset: number) => String((startMs + offset) * 1_000_000);
  const attributes = (values: Record<string, string>) =>
    Object.entries(values).map(([key, stringValue]) => ({ key, value: { stringValue } }));
  const message = (place: string, role: string) =>
    JSON.stringify([{ role, parts: [{ type: "text", content: mark(place) }] }]);
  const span = (spanId: string, name: string, own: Record<string, string>, more: object = {}) => ({
    traceId: TRACE,
    spanId,
    name,
    kind: 1,
    startTimeUnixNano: ns(0),
    endTimeUnixNano: ns(900),
    attributes: attributes({ "gen_ai.conversation.id": SESSION, "user.id": "u-1", ...own }),
    ...more,
  });
  const failed = {
    status: { code: 2, message: mark("spans.status_message") },
    events: [
      {
        name: "exception",
        timeUnixNano: ns(500),
        attributes: attributes({
          "exception.type": `Failed: ${mark("spans.exception_type")}`,
          "exception.message": mark("spans.exception_message"),
          "exception.stacktrace": mark("spans.exception_stacktrace"),
        }),
      },
    ],
    links: [
      {
        traceId: "d".repeat(32),
        spanId: "d".repeat(16),
        attributes: attributes({ "gen_ai.input.messages": mark("spans.link") }),
      },
    ],
  };
  return {
    resourceSpans: [
      {
        resource: { attributes: attributes({ "service.name": "marked-agent" }) },
        scopeSpans: [
          {
            scope: { name: "marked" },
            spans: [
              span(
                ROOT_SPAN,
                "invoke_agent marked",
                {
                  "gen_ai.operation.name": "invoke_agent",
                  "gen_ai.agent.name": "marked",
                  "gen_ai.input.messages": message("spans.agent_input", "user"),
                  "gen_ai.output.messages": message("spans.agent_output", "assistant"),
                  user_prompt: mark("spans.user_prompt"),
                  "error.type": `Failed: ${mark("spans.run_error_type")}`,
                },
                { status: { code: 2 } },
              ),
              span(
                "e".repeat(16),
                "chat gpt-5",
                {
                  "gen_ai.operation.name": "chat",
                  "gen_ai.request.model": "gpt-5",
                  "gen_ai.input.messages": message("spans.chat_input", "user"),
                  "gen_ai.output.messages": message("spans.chat_output", "assistant"),
                  "gen_ai.system_instructions": message("spans.system", "system"),
                },
                { parentSpanId: ROOT_SPAN },
              ),
              span(
                TOOL_SPAN,
                "execute_tool find_drawing",
                {
                  "gen_ai.operation.name": "execute_tool",
                  "gen_ai.tool.name": "find_drawing",
                  "gen_ai.tool.call.arguments": mark("spans.tool_arguments"),
                  "gen_ai.tool.call.result": mark("spans.tool_result"),
                  "ratel.search.query": mark("spans.search_query"),
                  tool_input: mark("spans.tool_input"),
                  "error.type": `Failed: ${mark("spans.tool_error_type")}`,
                  "ratel.experiment.name": EXPERIMENT,
                  "ratel.experiment.arm": "ratel",
                  "ratel.experiment.result_attrs": mark("spans.experiment_result"),
                },
                { parentSpanId: ROOT_SPAN, ...failed },
              ),
              span(
                "f".repeat(16),
                "execute_tool find_drawing",
                {
                  "gen_ai.operation.name": "execute_tool",
                  "gen_ai.tool.name": "find_drawing",
                  "gen_ai.tool.call.arguments": mark("spans.tool_arguments"),
                  "gen_ai.tool.call.result": mark("spans.tool_result"),
                  "ratel.search.query": mark("spans.search_query"),
                  tool_input: mark("spans.tool_input"),
                  "ratel.experiment.name": EXPERIMENT,
                  "ratel.experiment.arm": "ratel",
                  "ratel.experiment.result_attrs": mark("spans.experiment_result"),
                },
                { parentSpanId: ROOT_SPAN },
              ),
            ],
          },
        ],
      },
    ],
  };
}
