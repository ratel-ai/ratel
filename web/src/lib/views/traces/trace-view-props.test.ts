import assert from "node:assert/strict";
import { test } from "node:test";
import type { OtelSpan } from "@/lib/ingest/otlp/schema";
import { toOtelSpanRows } from "@/lib/ingest/otlp/span-rows";
import { loadTraceViewProps, type TraceViewPropsDeps } from "@/lib/views/traces/trace-view-props";

const TRACE = "0123456789abcdef0123456789abcdef";
// Stored as ingest stores it.
const [failed] = toOtelSpanRows("p-1", [
  {
    traceId: TRACE,
    spanId: "0123456789abcdef",
    parentSpanId: null,
    name: "chat gpt-5",
    kind: 3,
    startUnixMs: 1_750_000_000_000,
    endUnixMs: 1_750_000_001_000,
    attributes: {},
    resourceAttributes: {},
    scopeName: null,
    statusCode: 2,
    statusMessage: "Provider returned 503",
    events: [
      {
        name: "exception",
        timeUnixMs: 1,
        attributes: { "exception.type": "Boom", "exception.stacktrace": "at call" },
      },
    ],
  },
]) as unknown as OtelSpan[];

async function viewOf(readContent: TraceViewPropsDeps["readContent"]) {
  const props = await loadTraceViewProps(
    "p-1",
    TRACE,
    { listHref: "", compareHref: "", tab: undefined, spanId: null, unifiedRunStatus: false },
    {
      spans: async () => ({ spans: [failed], truncated: false }),
      lifecycle: async () => [],
      payload: async () => null,
      readContent,
    },
  );
  assert.ok(props);
  return props;
}

test("a failed step's message and stack trace follow the project's content setting", async () => {
  const shown = await viewOf(async () => true);
  assert.deepEqual(shown.waterfall.rows[0].span.errorDetail, {
    type: "Boom",
    message: "Provider returned 503",
    stacktrace: "at call",
  });

  const unreadable = async () => {
    throw new Error("the setting could not be read");
  };
  for (const readContent of [async () => false, unreadable]) {
    const hidden = await viewOf(readContent);
    assert.equal(hidden.waterfall.rows[0].span.errorDetail?.type, "Boom");
    assert.equal(hidden.waterfall.rows[0].span.errorDetail?.withheld, true);
    assert.doesNotMatch(JSON.stringify(hidden), /Provider returned 503|at call/);
  }
});
