import assert from "node:assert/strict";
import { test } from "node:test";
import type { NewOtelSpan } from "@/lib/ingest/otlp/schema";
import { seedSpans } from "@/lib/platform/clickhouse/seed/test-support";
import {
  loadInferredToolShare,
  toolCallsInferred,
} from "@/lib/readings/trace-signals/inferred-tools-query";
import { PROJECT_ID, setupDb } from "@/lib/readings/trace-signals/signals/integration-support";

/**
 * The share of a window's tool calls inferred from span shape (`ratel.tool.inferred`), which
 * the Ready page reads to say what an import could not record. New here: upstream proves the
 * query inside its importer's end-to-end test, which lives with the importer (ratel-platform).
 */

const NOW = new Date("2026-11-12T12:00:00.000Z");
const RECENT = "2026-11-10T09:00:00.000Z";
const OLD = "2026-10-01T09:00:00.000Z";

let seq = 0;
function span(options: {
  operation: string;
  inferred?: boolean;
  at?: string;
}): NewOtelSpan & { projectId: string } {
  seq += 1;
  const at = new Date(options.at ?? RECENT);
  return {
    id: `00000000-0000-4000-8000-${String(seq).padStart(12, "0")}`,
    projectId: PROJECT_ID,
    traceId: `t${seq}`,
    spanId: `s${seq}`,
    name: `step ${seq}`,
    kind: 1,
    spanClass: "tool",
    startedAt: at,
    endedAt: at,
    durationMs: 10,
    statusCode: 1,
    operationName: options.operation,
    attributes: options.inferred ? { "ratel.tool.inferred": true } : {},
  };
}

async function seed(rows: readonly (NewOtelSpan & { projectId: string })[]) {
  const { client } = await setupDb();
  await seedSpans(rows);
  return { client };
}

test("counts the window's tool spans and those marked inferred, nothing older or of another kind", async () => {
  const { client } = await seed([
    span({ operation: "execute_tool", inferred: true }),
    span({ operation: "execute_tool", inferred: true }),
    span({ operation: "execute_tool" }),
    span({ operation: "chat" }),
    span({ operation: "execute_tool", inferred: true, at: OLD }),
  ]);
  try {
    const share = await loadInferredToolShare(PROJECT_ID, { now: NOW, windowDays: 7 });
    assert.deepEqual(share, { toolSpans: 3, inferred: 2 });
    assert.equal(toolCallsInferred(share), true);
  } finally {
    await client.close();
  }
});

test("tool calls are inferred only when at least half of them are, and some are", () => {
  assert.equal(toolCallsInferred(null), false);
  assert.equal(toolCallsInferred({ toolSpans: 0, inferred: 0 }), false);
  assert.equal(toolCallsInferred({ toolSpans: 4, inferred: 1 }), false);
  assert.equal(toolCallsInferred({ toolSpans: 4, inferred: 2 }), true);
});
