import assert from "node:assert/strict";
import { test } from "node:test";
import { createPromptMatch } from "@/lib/ingest/prompt-match/ingest";
import type { PromptCandidate } from "@/lib/ingest/prompt-match/match";
import type { Organization } from "@/lib/platform/organizations";
import { type PersistSpansDeps, persistDecodedSpans } from "./ingest-spans";
import type { OtelSpanRow } from "./span-rows";
import type { DecodedSpan } from "./types";

/**
 * At ingest, a model call whose system text holds a stored prompt version gets that version as
 * span attributes (RTL-2303, ADR-0030). The text is compared and dropped: only the result is
 * stored, also for a project that keeps no content.
 */

const T0 = 1_700_000_000_000;
const SUPPORT = "You are the support agent of Acme. Answer in two sentences.";

const stored: PromptCandidate[] = [
  { name: "support", version: 3, candidateId: null, text: SUPPORT, createdAt: new Date(T0) },
];

function chat(n: number, system: string, extra: DecodedSpan["attributes"] = {}): DecodedSpan {
  return {
    traceId: "c".repeat(32),
    spanId: String(n).repeat(16),
    parentSpanId: null,
    name: "chat claude-haiku-5-5",
    kind: 3,
    startUnixMs: T0 + n * 100,
    endUnixMs: T0 + n * 100 + 80,
    attributes: {
      "gen_ai.operation.name": "chat",
      "gen_ai.request.model": "claude-haiku-5-5",
      "gen_ai.usage.input_tokens": 100,
      "gen_ai.usage.output_tokens": 10,
      "gen_ai.system_instructions": JSON.stringify([{ type: "text", content: system }]),
      ...extra,
    },
    events: [],
    statusCode: 0,
    resourceAttributes: { "service.name": "acme-support" },
    scopeName: "acme-support",
  };
}

async function persist(spans: DecodedSpan[]) {
  const spanRows: OtelSpanRow[] = [];
  const deps = {
    insertEventsWithMetrics: async () => {},
    insertTraceEvents: async (_: string, rows: unknown[]) => ({ accepted: rows.length }),
    insertOtelSpans: async (_: string, rows: OtelSpanRow[]) => {
      spanRows.push(...rows);
      return { accepted: rows.length };
    },
    agentSpanDedupe: null,
    traceTurns: { enqueueBuild: async () => ({ id: "job-1" }), scheduleProjectDrain: () => {} },
    promptMatch: createPromptMatch({ load: async () => stored }).match,
    logError: () => {},
    captureFailure: () => {},
  } as unknown as PersistSpansDeps;
  const result = await persistDecodedSpans(
    spans,
    {
      projectId: "p1",
      organization: { id: "o1", slug: "o1" } as Organization,
      endpoint: "/v1/traces",
    },
    deps,
  );
  assert.ok(result.ok);
  return spanRows;
}

test("a call that ran a stored version keeps the version, and never the prompt text", async () => {
  const [row] = await persist([chat(1, `${SUPPORT}\nToday is Monday.`)]);
  assert.equal(row?.attributes["ratel.prompt.inferred_name"], "support");
  assert.equal(row?.attributes["ratel.prompt.inferred_version"], 3);
  assert.equal(row?.attributes["ratel.prompt.match"], "text");
  assert.ok(!JSON.stringify(row).includes("support agent of Acme"));
});

test("a call that names its version through the SDK, or ran other text, gets no inferred version", async () => {
  const rows = await persist([
    chat(1, SUPPORT, { "ratel.prompt.name": "support", "ratel.prompt.version": "2" }),
    chat(2, "You are a pirate. Say arr in every answer."),
  ]);
  for (const row of rows) assert.equal(row.attributes["ratel.prompt.match"], undefined);
  assert.equal(rows[0]?.attributes["ratel.prompt.version"], "2");
});
