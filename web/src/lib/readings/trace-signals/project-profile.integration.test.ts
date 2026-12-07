import assert from "node:assert/strict";
import { test } from "node:test";
import type { PGlite } from "@electric-sql/pglite";
import {
  loadDetectedProfile,
  loadProfileOverride,
  projectProfileFor,
  saveProfileOverride,
} from "@/lib/readings/trace-signals/profile-store";
import { detectProfile } from "@/lib/readings/trace-signals/project-profile";
import { loadSetupCounts } from "@/lib/readings/trace-signals/setup-facts-query";
import { PROJECT_ID, setupDb } from "@/lib/readings/trace-signals/signals/integration-support";
import { loadOtelFacts } from "@/lib/readings/trace-signals/signals/otel-facts-query";

/**
 * The profile against a real schema (RTL-410): an agent host's spans as Beluga
 * MCP sends them (an `invoke_agent` root, its tool calls, no model spans), the
 * root facts the run-level signals read, and the project override.
 */

const WINDOW = { start: new Date("2026-11-01T00:00:00Z"), end: new Date("2026-11-20T00:00:00Z") };
let spanCounter = 0;

async function insertSpan(
  client: PGlite,
  span: {
    traceId: string;
    parent: string | null;
    operation: string;
    name?: string;
    status?: number;
    attributes?: Record<string, unknown>;
    at?: string;
    spanClass?: string;
  },
): Promise<string> {
  spanCounter += 1;
  const spanId = spanCounter.toString(16).padStart(16, "0");
  const id = `00000000-0000-4000-8000-${spanCounter.toString().padStart(12, "0")}`;
  const at = span.at ?? "2026-11-10T12:00:00Z";
  await client.query(
    `insert into otel_spans (id, project_id, trace_id, span_id, parent_span_id, name, kind, span_class, started_at, ended_at, duration_ms, status_code, operation_name, attributes)
     values ($1, $2, $3, $4, $5, $6, 1, $7, $8, $8, 10, $9, $10, $11::jsonb)`,
    [
      id,
      PROJECT_ID,
      span.traceId,
      spanId,
      span.parent,
      span.name ?? span.operation,
      span.spanClass ?? (span.operation === "execute_tool" ? "tool" : "other"),
      at,
      span.status ?? 0,
      span.operation,
      JSON.stringify(span.attributes ?? {}),
    ],
  );
  return spanId;
}

async function agentRun(
  client: PGlite,
  traceId: string,
  root: { status?: number; attributes?: Record<string, unknown> },
  tools: readonly Record<string, unknown>[],
) {
  const rootId = await insertSpan(client, {
    traceId,
    parent: null,
    operation: "invoke_agent",
    name: "invoke_agent claude",
    ...root,
  });
  for (const attributes of tools)
    await insertSpan(client, { traceId, parent: rootId, operation: "execute_tool", attributes });
}

test("an agent host's spans count as an agent host, and its roots read as run facts", async () => {
  const { client, db } = await setupDb();
  const named = { "gen_ai.agent.name": "codex" };
  await agentRun(
    client,
    "a".repeat(32),
    { attributes: { "service.version": "3.8.0", "ratel.run.outcome": "ok" } },
    [named, named],
  );
  await agentRun(
    client,
    "b".repeat(32),
    { attributes: { "service.version": "3.8.0", "ratel.run.outcome": "failed" } },
    [named],
  );
  await agentRun(
    client,
    "c".repeat(32),
    { status: 2, attributes: { "service.version": "3.7.0" } },
    [{}],
  );

  const counts = await loadSetupCounts(PROJECT_ID, WINDOW, db, { spanShapes: true });
  assert.deepEqual(counts.otel.spans, {
    roots: 3,
    agentRoots: 3,
    agentRootsWithAsk: 0,
    rootsWithRunOutcome: 2,
    rootsWithRunAttrs: 2,
    searchSpans: 0,
    searchSpansWithQuery: 0,
    toolSpans: 4,
    toolSpansWithAgentName: 3,
  });
  assert.deepEqual(detectProfile(counts), { watch: "agent_host", content: "none_by_design" });

  const off = await loadOtelFacts(PROJECT_ID, WINDOW, db);
  assert.equal(off?.roots, undefined, "projectProfiles off: the root spans are not read");
  assert.equal(off?.toolNaming, undefined);
  const facts = await loadOtelFacts(PROJECT_ID, WINDOW, db, undefined, { runFacts: true });
  assert.deepEqual(facts?.roots?.get("a".repeat(32)), {
    failed: false,
    version: "3.8.0",
    runAttrs: true,
    agentRun: true,
  });
  assert.equal(facts?.roots?.get("b".repeat(32))?.failed, true, "a failed ratel.run.outcome");
  assert.equal(facts?.roots?.get("c".repeat(32))?.failed, true, "an error status");
  assert.equal(facts?.roots?.get("c".repeat(32))?.runAttrs, false);
  assert.deepEqual(facts?.toolNaming?.get("c".repeat(32)), { tools: 1, unnamed: 1 });
  assert.deepEqual(facts?.toolNaming?.get("a".repeat(32)), { tools: 2, unnamed: 0 });
});

test("a search gateway's spans count as Ratel searches with their queries", async () => {
  const { client, db } = await setupDb();
  for (const trace of ["d", "e"]) {
    const root = await insertSpan(client, {
      traceId: trace.repeat(32),
      parent: null,
      operation: "gateway",
    });
    await client.query(
      `update otel_spans set span_class = 'ratel_search', search_query = 'find a hotel' where span_id = $1`,
      [root],
    );
  }
  const counts = await loadSetupCounts(PROJECT_ID, WINDOW, db, { spanShapes: true });
  assert.equal(counts.otel.spans?.searchSpans, 2);
  assert.equal(counts.otel.spans?.searchSpansWithQuery, 2);
  assert.deepEqual(detectProfile(counts), { watch: "search_gateway", content: "text" });
});

test("the override is kept per project, cleared with both axes unset, and read over the detection", async () => {
  const { client, db } = await setupDb();
  assert.equal(await loadProfileOverride(PROJECT_ID, db), null);
  await saveProfileOverride(PROJECT_ID, { watch: "tool_server", content: null }, db);
  assert.deepEqual(await loadProfileOverride(PROJECT_ID, db), {
    watch: "tool_server",
    content: null,
  });
  await saveProfileOverride(PROJECT_ID, { watch: "agent_host", content: "none_by_design" }, db);
  assert.deepEqual(await loadProfileOverride(PROJECT_ID, db), {
    watch: "agent_host",
    content: "none_by_design",
  });

  await client.query(
    `insert into trace_signal_runs (project_id, trigger, status, window_days, window_start, window_end, summary, created_at)
     values ($1, 'scheduled', 'completed', 7, now() - interval '7 days', now(), $2::jsonb, now())`,
    [
      PROJECT_ID,
      JSON.stringify({
        version: 1,
        profile: { version: 1, detected: { watch: "conversational", content: "structure_only" } },
      }),
    ],
  );
  assert.deepEqual(await loadDetectedProfile(PROJECT_ID, db), {
    watch: "conversational",
    content: "structure_only",
  });

  const resolved = await projectProfileFor(PROJECT_ID, null, {
    enabled: async () => true,
    detected: (id) => loadDetectedProfile(id, db),
    override: (id) => loadProfileOverride(id, db),
  });
  assert.equal(resolved?.watch, "agent_host");
  assert.equal(resolved?.overridden, true);
  assert.deepEqual(resolved?.detected, { watch: "conversational", content: "structure_only" });

  await saveProfileOverride(PROJECT_ID, { watch: null, content: null }, db);
  assert.equal(await loadProfileOverride(PROJECT_ID, db), null);
});

test("a failed root read drops the root facts only, never the rest of the OTel facts", async () => {
  const { client, db } = await setupDb();
  await client.query(
    `insert into trace_events (id, project_id, type, session_id, occurred_at, received_at, client_event_id, trace_id, ingest_source, error_message, payload)
     values ('99999999-9999-4999-8999-999999999999', $1, 'invoke_error', 's-1', '2026-11-10T12:00:00Z', '2026-11-10T12:00:00Z', 'e-1', $2, 'otlp', 'timeout', '{}'::jsonb)`,
    [PROJECT_ID, "f".repeat(32)],
  );
  await client.exec("drop table otel_spans cascade");
  const facts = await loadOtelFacts(PROJECT_ID, WINDOW, db, undefined, { runFacts: true });
  assert.ok(facts, "the facts still load");
  assert.equal(facts.stepFacts.get("99999999-9999-4999-8999-999999999999")?.errorType, "timeout");
  assert.equal(facts.roots?.size, 0);
  assert.equal(facts.toolNaming?.size, 0);
});

test("an emitter's own argument hash is read only with projectProfiles on", async () => {
  const { client, db } = await setupDb();
  await client.query(
    `insert into trace_events (id, project_id, type, session_id, occurred_at, received_at, client_event_id, trace_id, ingest_source, payload)
     values ('88888888-8888-4888-8888-888888888888', $1, 'invoke_end', 's-1', '2026-11-10T12:00:00Z', '2026-11-10T12:00:00Z', 'e-1', $2, 'otlp', '{"sent_arg_hash":"h-1"}'::jsonb)`,
    [PROJECT_ID, "9".repeat(32)],
  );
  const id = "88888888-8888-4888-8888-888888888888";
  const off = await loadOtelFacts(PROJECT_ID, WINDOW, db);
  assert.equal(off?.stepFacts.get(id)?.argHash ?? null, null, "off: as before RTL-410");
  const on = await loadOtelFacts(PROJECT_ID, WINDOW, db, undefined, { emitterArgHash: true });
  assert.equal(on?.stepFacts.get(id)?.argHash, "h-1");
});
