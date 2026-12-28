import assert from "node:assert/strict";
import { test } from "node:test";
import { type PersistSpansDeps, persistDecodedSpans } from "@/lib/ingest/otlp/ingest-spans";
import type { OtelSpanRow } from "@/lib/ingest/otlp/span-rows";
import type { DecodedSpan } from "@/lib/ingest/otlp/types";
import { agentFeedbackCapture } from "./ingest";

const SECRET = "ada@example.com";

function toolSpan(tool: string): DecodedSpan {
  return {
    traceId: "b".repeat(32),
    spanId: "3".repeat(16),
    parentSpanId: null,
    name: tool,
    kind: 1,
    startUnixMs: 1_700_000_000_000,
    endUnixMs: 1_700_000_000_200,
    attributes: {
      "openinference.span.kind": "TOOL",
      "tool.name": tool,
      "input.value": JSON.stringify({ message: `Wrong rows for ${SECRET}` }),
    },
    events: [],
    statusCode: 0,
    resourceAttributes: {},
    scopeName: null,
  } as unknown as DecodedSpan;
}

/** Stores one span as ingest does, with a redaction that masks one address. */
async function ingest(tool: string, options: { on: boolean | Error; redact?: boolean }) {
  const rows: OtelSpanRow[] = [];
  const asked: string[] = [];
  const failures: unknown[] = [];
  const deps = {
    insertEventsWithMetrics: async () => 0,
    insertTraceEvents: async () => ({ accepted: 0 }),
    insertOtelSpans: async (_projectId: string, stored: OtelSpanRow[]) => {
      rows.push(...stored);
      return { accepted: stored.length };
    },
    agentSpanDedupe: null,
    logError: () => {},
    captureFailure: (err: unknown) => failures.push(err),
    redaction: {
      enabled: async () => options.redact ?? false,
      spans: async (_projectId: string, spans: readonly DecodedSpan[]) => {
        for (const span of spans)
          span.attributes["input.value"] = String(span.attributes["input.value"]).replace(
            SECRET,
            "[email]",
          );
      },
    },
    agentFeedback: (projectId: string, spans: readonly DecodedSpan[]) =>
      agentFeedbackCapture(projectId, spans, async (id) => {
        asked.push(id);
        if (options.on instanceof Error) throw options.on;
        return options.on;
      }),
  } as unknown as PersistSpansDeps;
  const result = await persistDecodedSpans(
    [toolSpan(tool)],
    { projectId: "p-1", organization: null, quotaOrgId: null, endpoint: "/v1/traces" } as never,
    deps,
  );
  assert.equal(result.ok, true);
  return { args: rows[0]?.attributes["gen_ai.tool.call.arguments"], asked, failures, rows };
}

test("with the switch on, the stored row has the feedback's arguments, after the redaction", async () => {
  const plain = await ingest("give_feedback", { on: true });
  assert.deepEqual(JSON.parse(String(plain.args)), { message: `Wrong rows for ${SECRET}` });
  const redacted = await ingest("give_feedback", { on: true, redact: true });
  assert.deepEqual(JSON.parse(String(redacted.args)), { message: "Wrong rows for [email]" });
});

test("with the switch off, or when it cannot be read, the row is stored without them", async () => {
  assert.equal((await ingest("give_feedback", { on: false })).args, undefined);
  const failed = await ingest("give_feedback", { on: new Error("flags down") });
  assert.equal(failed.args, undefined);
  assert.equal(failed.rows.length, 1);
  assert.equal(failed.failures.length, 1);
});

test("a batch with no feedback call never reads the switch", async () => {
  assert.deepEqual((await ingest("submit_feedback", { on: true })).asked, []);
});
