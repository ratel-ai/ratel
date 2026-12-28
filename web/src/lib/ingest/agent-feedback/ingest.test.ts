import assert from "node:assert/strict";
import { test } from "node:test";
import { type PersistSpansDeps, persistDecodedSpans } from "@/lib/ingest/otlp/ingest-spans";
import type { OtelSpanRow } from "@/lib/ingest/otlp/span-rows";
import type { DecodedSpan } from "@/lib/ingest/otlp/types";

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
async function ingest(tool: string, options: { redact?: boolean } = {}) {
  const rows: OtelSpanRow[] = [];
  const deps = {
    insertEventsWithMetrics: async () => 0,
    insertTraceEvents: async () => ({ accepted: 0 }),
    insertOtelSpans: async (_projectId: string, stored: OtelSpanRow[]) => {
      rows.push(...stored);
      return { accepted: stored.length };
    },
    agentSpanDedupe: null,
    logError: () => {},
    captureFailure: () => {},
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
  } as unknown as PersistSpansDeps;
  const result = await persistDecodedSpans(
    [toolSpan(tool)],
    { projectId: "p-1", organization: null, quotaOrgId: null, endpoint: "/v1/traces" } as never,
    deps,
  );
  assert.equal(result.ok, true);
  return rows[0]?.attributes["gen_ai.tool.call.arguments"];
}

test("the stored row has the feedback's arguments, after the redaction", async () => {
  const plain = await ingest("give_feedback");
  assert.deepEqual(JSON.parse(String(plain)), { message: `Wrong rows for ${SECRET}` });
  const redacted = await ingest("give_feedback", { redact: true });
  assert.deepEqual(JSON.parse(String(redacted)), { message: "Wrong rows for [email]" });
  assert.equal(await ingest("submit_feedback"), undefined);
});
