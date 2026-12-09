import assert from "node:assert/strict";
import { test } from "node:test";
import type { PGlite } from "@electric-sql/pglite";
import { turn } from "@/lib/ledger/test-support";
import { loadStepSpans } from "@/lib/readings/trace-signals/run-steps/query";
import { readRunSteps } from "@/lib/readings/trace-signals/run-steps/read";
import { parseStoredRunSteps } from "@/lib/readings/trace-signals/run-steps/types";
import { computeProjectTraceSignals } from "@/lib/readings/trace-signals/signals/compute-job";
import {
  jobDeps,
  PROJECT_ID,
  seedLedger,
  setupDb,
} from "@/lib/readings/trace-signals/signals/integration-support";

/**
 * Run steps against a real schema (ADR-0020): spans of a pipeline (no model, no tool: plain steps),
 * a chat (model calls in one conversation) and an MCP server (one tool call per trace) read as
 * one model, and the signal run stores them only with `runSteps` on.
 */

const NOW = new Date("2026-09-02T00:00:00Z");
const WINDOW = { start: new Date("2026-08-01T00:00:00Z"), end: NOW };
let counter = 0;

async function insertSpan(
  client: PGlite,
  span: {
    traceId: string;
    name: string;
    spanClass?: string;
    parent?: string | null;
    session?: string | null;
    model?: string | null;
    at: string;
    ms?: number;
    status?: number;
    attributes?: object;
  },
): Promise<string> {
  counter += 1;
  const spanId = counter.toString(16).padStart(16, "0");
  await client.query(
    `insert into otel_spans (id, project_id, trace_id, span_id, parent_span_id, name, kind, span_class, started_at, ended_at, duration_ms, status_code, session_id, model, attributes)
     values ($1, $2, $3, $4, $5, $6, 1, $7, $8, $8, $9, $10, $11, $12, $13::jsonb)`,
    [
      `00000000-0000-4000-8000-${counter.toString().padStart(12, "0")}`,
      PROJECT_ID,
      span.traceId,
      spanId,
      span.parent ?? null,
      span.name,
      span.spanClass ?? "other",
      span.at,
      span.ms ?? 100,
      span.status ?? 0,
      span.session ?? null,
      span.model ?? null,
      JSON.stringify(span.attributes ?? {}),
    ],
  );
  return spanId;
}

async function seedSpans(client: PGlite): Promise<void> {
  for (let i = 0; i < 5; i += 1) {
    // Inside the signal run's window (the days before NOW); traces differ by id.
    const day = "2026-09-01";
    // A pipeline: plain steps under a root, no model and no tool.
    const root = await insertSpan(client, {
      traceId: `pipe-${i}`,
      name: "nightly_ingest",
      at: `${day}T01:00:00Z`,
    });
    await insertSpan(client, {
      traceId: `pipe-${i}`,
      name: "extract",
      parent: root,
      at: `${day}T01:00:01Z`,
    });
    await insertSpan(client, {
      traceId: `pipe-${i}`,
      name: "load",
      parent: root,
      at: `${day}T01:00:02Z`,
      status: i === 0 ? 2 : 0,
    });
    // A chat: two traces of one conversation, a model call each.
    for (const [t, at] of [
      ["a", "10:00:00"],
      ["b", "10:01:00"],
    ] as const) {
      const call = await insertSpan(client, {
        traceId: `chat-${i}-${t}`,
        name: "chat gpt-5",
        spanClass: "llm_call",
        model: "gpt-5",
        session: `conv-${i}`,
        at: `${day}T${at}Z`,
      });
      // The HTTP request inside the model call is part of that step.
      await insertSpan(client, {
        traceId: `chat-${i}-${t}`,
        name: "POST",
        parent: call,
        at: `${day}T${at}Z`,
      });
    }
    // An MCP server: one tool call per trace.
    await insertSpan(client, {
      traceId: `mcp-${i}`,
      name: "execute_tool task_get",
      spanClass: "tool",
      at: `${day}T12:00:00Z`,
      attributes: { "gen_ai.tool.name": "task_get" },
    });
  }
}

test("pipelines, chats and tool servers read as one model of steps", async () => {
  const { client, db } = await setupDb();
  await seedSpans(client);
  const flows = await readRunSteps(PROJECT_ID, WINDOW, db);

  assert.equal(flows.runs, 20, "a run is a turn: 5 pipeline traces, 10 chat turns, 5 tool calls");
  assert.equal(flows.conversations, 15, "the 10 chat turns came from 5 conversations");
  const chat = flows.shapes.find((s) => s.steps[0]?.label === "gpt-5");
  assert.equal(chat?.runs, 10);
  assert.equal(chat?.conversations, 5);
  const labels = flows.shapes.map((s) => s.steps.map((step) => step.label).join(" > ")).sort();
  assert.deepEqual(labels, ["gpt-5", "nightly_ingest > extract > load", "task_get"]);
  const load = flows.steps.find((s) => s.label === "load");
  assert.equal(load?.failed, 1);
  assert.ok(!flows.steps.some((s) => s.label === "POST"), "a model call's HTTP span is not a step");
  const pipeline = flows.shapes.find((s) => s.steps.length === 3);
  assert.equal(pipeline?.finished, 4, "the run whose last step failed did not finish");
});

test("a busy window reads its newest spans and says so", async () => {
  const { client, db } = await setupDb();
  await seedSpans(client);
  const page = await loadStepSpans(PROJECT_ID, WINDOW, db, 4);
  assert.equal(page.spans.length, 4);
  assert.equal(page.truncated, true);
});

test("the signal run stores step sequences only with the runSteps flag on", async () => {
  for (const on of [false, true]) {
    const { client, db } = await setupDb();
    await seedLedger(client, db, [turn({ lane: "otlp", traceId: "mcp-0" }).end("task_get")]);
    await seedSpans(client);
    await computeProjectTraceSignals(
      PROJECT_ID,
      { trigger: "manual" },
      {
        ...jobDeps(db, NOW),
        runStepsEnabled: async () => on,
        readRunSteps: (projectId, window) => readRunSteps(projectId, window, db),
      },
    );
    const [run] = (
      await client.query<{ summary: { runSteps?: unknown } }>(
        "select summary from trace_signal_runs where status = 'completed'",
      )
    ).rows;
    assert.ok(run, "the run completed");
    if (on) assert.equal(parseStoredRunSteps(run.summary.runSteps)?.runs, 20);
    else assert.equal(run.summary.runSteps, undefined, "off: nothing stored, as before");
  }
});

test("a failed step sequences read never fails the signal run", async () => {
  const { client, db } = await setupDb();
  await seedLedger(client, db, [turn({ lane: "otlp", traceId: "mcp-0" }).end("task_get")]);
  await computeProjectTraceSignals(
    PROJECT_ID,
    { trigger: "manual" },
    {
      ...jobDeps(db, NOW),
      runStepsEnabled: async () => true,
      readRunSteps: async () => {
        throw new Error("spans unreadable");
      },
    },
  );
  const [run] = (
    await client.query<{ summary: { runSteps?: unknown } }>(
      "select summary from trace_signal_runs where status = 'completed'",
    )
  ).rows;
  assert.ok(run);
  assert.equal(run.summary.runSteps, undefined);
});
