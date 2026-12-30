import assert from "node:assert/strict";
import { test } from "node:test";
import { turn } from "@/lib/ledger/test-support";
import { seedSpans } from "@/lib/platform/clickhouse/seed/test-support";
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
 * one model, and the signal run stores them.
 */

const NOW = new Date("2026-09-02T00:00:00Z");
const WINDOW = { start: new Date("2026-08-01T00:00:00Z"), end: NOW };
let counter = 0;

async function insertSpan(span: {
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
}): Promise<string> {
  counter += 1;
  const spanId = counter.toString(16).padStart(16, "0");
  const at = new Date(span.at);
  await seedSpans([
    {
      id: `00000000-0000-4000-8000-${counter.toString().padStart(12, "0")}`,
      projectId: PROJECT_ID,
      traceId: span.traceId,
      spanId,
      parentSpanId: span.parent ?? null,
      name: span.name,
      kind: 1,
      spanClass: span.spanClass ?? "other",
      startedAt: at,
      endedAt: at,
      durationMs: span.ms ?? 100,
      statusCode: span.status ?? 0,
      sessionId: span.session ?? null,
      model: span.model ?? null,
      attributes: (span.attributes ?? {}) as Record<string, unknown>,
    },
  ]);
  return spanId;
}

async function seedFlowSpans(): Promise<void> {
  for (let i = 0; i < 5; i += 1) {
    // Inside the signal run's window (the days before NOW); traces differ by id.
    const day = "2026-09-01";
    // A pipeline: plain steps under a root, no model and no tool.
    const root = await insertSpan({
      traceId: `pipe-${i}`,
      name: "nightly_ingest",
      at: `${day}T01:00:00Z`,
    });
    await insertSpan({
      traceId: `pipe-${i}`,
      name: "extract",
      parent: root,
      at: `${day}T01:00:01Z`,
    });
    await insertSpan({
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
      const call = await insertSpan({
        traceId: `chat-${i}-${t}`,
        name: "chat gpt-5",
        spanClass: "llm_call",
        model: "gpt-5",
        session: `conv-${i}`,
        at: `${day}T${at}Z`,
      });
      // The HTTP request inside the model call is part of that step.
      await insertSpan({
        traceId: `chat-${i}-${t}`,
        name: "POST",
        parent: call,
        at: `${day}T${at}Z`,
      });
    }
    // An MCP server: one tool call per trace.
    await insertSpan({
      traceId: `mcp-${i}`,
      name: "execute_tool task_get",
      spanClass: "tool",
      at: `${day}T12:00:00Z`,
      attributes: { "gen_ai.tool.name": "task_get" },
    });
  }
}

test("pipelines, chats and tool servers read as one model of steps", async () => {
  await setupDb();
  await seedFlowSpans();
  const flows = await readRunSteps(PROJECT_ID, WINDOW);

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
  await setupDb();
  await seedFlowSpans();
  const page = await loadStepSpans(PROJECT_ID, WINDOW, undefined, 4);
  assert.equal(page.spans.length, 4);
  assert.equal(page.truncated, true);
});

test("a window of several weeks reads its newest spans, newest first", async () => {
  await setupDb();
  // Out of time order, so the order comes from the read.
  for (const day of ["08-05", "08-31", "08-12", "08-28", "08-20", "08-24"]) {
    await insertSpan({ traceId: `weeks-${day}`, name: day, at: `2026-${day}T06:00:00Z` });
  }
  const page = await loadStepSpans(PROJECT_ID, WINDOW, undefined, 4);
  assert.deepEqual(
    page.spans.map((span) => span.name),
    ["08-31", "08-28", "08-24", "08-20"],
  );
  assert.equal(page.truncated, true);
});

test("a quiet window reads back to its start", async () => {
  await setupDb();
  for (const day of ["06-10", "07-15", "08-30"]) {
    await insertSpan({ traceId: `quiet-${day}`, name: day, at: `2026-${day}T06:00:00Z` });
  }
  const window = { start: new Date("2026-06-04T00:00:00Z"), end: NOW };
  const page = await loadStepSpans(PROJECT_ID, window, undefined, 3);
  assert.deepEqual(
    page.spans.map((span) => span.name),
    ["08-30", "07-15", "06-10"],
  );
  assert.equal(page.truncated, false, "exactly the limit is not a cut window");
});

test("the window's start is in it and its end is not", async () => {
  await setupDb();
  const edges = {
    end: "2026-09-02T00:00:00Z",
    inside: "2026-08-30T00:00:00Z",
    start: "2026-08-01T00:00:00Z",
    "before start": "2026-07-31T23:59:59.999Z",
  };
  for (const [name, at] of Object.entries(edges)) {
    await insertSpan({ traceId: `edge-${name}`, name, at });
  }
  const page = await loadStepSpans(PROJECT_ID, WINDOW);
  assert.deepEqual(
    page.spans.map((span) => span.name),
    ["inside", "start"],
  );
  assert.equal(page.truncated, false);
});

test("a project that stopped days ago reads its newest spans", async () => {
  await setupDb();
  for (const day of ["08-20", "08-21", "08-22", "08-23", "08-24"]) {
    await insertSpan({ traceId: `idle-${day}`, name: day, at: `2026-${day}T06:00:00Z` });
  }
  const page = await loadStepSpans(PROJECT_ID, WINDOW, undefined, 3);
  assert.deepEqual(
    page.spans.map((span) => span.name),
    ["08-24", "08-23", "08-22"],
  );
  assert.equal(page.truncated, true);
});

test("spans that start together where the read is cut never pass the limit", async () => {
  await setupDb();
  const together = "2026-08-20T06:00:00Z";
  for (const name of ["a", "b", "c", "d"]) {
    await insertSpan({ traceId: `tie-${name}`, name, at: together });
  }
  await insertSpan({ traceId: "tie-new", name: "new", at: "2026-08-21T06:00:00Z" });
  await insertSpan({ traceId: "tie-old", name: "old", at: "2026-08-19T06:00:00Z" });
  const page = await loadStepSpans(PROJECT_ID, WINDOW, undefined, 3);
  assert.equal(page.spans.length, 3);
  assert.equal(page.spans[0]?.name, "new");
  assert.deepEqual(
    page.spans.slice(1).map((span) => span.startedAt),
    [new Date(together), new Date(together)],
  );
  assert.equal(page.truncated, true);
});

test("the signal run stores step sequences", async () => {
  const { client, db } = await setupDb();
  await seedLedger(client, db, [turn({ lane: "otlp", traceId: "mcp-0" }).end("task_get")]);
  await seedFlowSpans();
  await computeProjectTraceSignals(
    PROJECT_ID,
    { trigger: "manual" },
    {
      ...jobDeps(db, NOW),
      readRunSteps: (projectId, window) => readRunSteps(projectId, window),
    },
  );
  const [run] = (
    await client.query<{ summary: { runSteps?: unknown } }>(
      "select summary from trace_signal_runs where status = 'completed'",
    )
  ).rows;
  assert.ok(run, "the run completed");
  assert.equal(parseStoredRunSteps(run.summary.runSteps)?.runs, 20);
});

test("a failed step sequences read never fails the signal run", async () => {
  const { client, db } = await setupDb();
  await seedLedger(client, db, [turn({ lane: "otlp", traceId: "mcp-0" }).end("task_get")]);
  await computeProjectTraceSignals(
    PROJECT_ID,
    { trigger: "manual" },
    {
      ...jobDeps(db, NOW),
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
