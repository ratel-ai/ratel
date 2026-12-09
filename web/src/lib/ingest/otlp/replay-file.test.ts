import assert from "node:assert/strict";
import { test } from "node:test";
import {
  batchReplay,
  DEFAULT_REPLAY_LIMITS,
  INGEST_MAX_BODY_BYTES,
  INGEST_MAX_ITEMS,
  parseOtlpJson,
  type ReplayBatch,
} from "./replay-file";
import { MAX_BODY_BYTES, MAX_SPANS } from "./route-handler";

function span(id: number, extra = "") {
  return {
    traceId: "0".repeat(31) + (id % 10),
    spanId: String(id).padStart(16, "0"),
    name: `s${id}${extra}`,
  };
}

function traces(resource: string, spans: unknown[], scope = "lib") {
  return {
    resourceSpans: [
      {
        resource: { attributes: [{ key: "service.name", value: { stringValue: resource } }] },
        scopeSpans: [{ scope: { name: scope }, spans }],
      },
    ],
  };
}

function spanNames(batch: ReplayBatch): string[] {
  const body = batch.body as ReturnType<typeof traces>;
  return body.resourceSpans.flatMap((rs) =>
    rs.scopeSpans.flatMap((ss) => ss.spans.map((s) => (s as { name: string }).name)),
  );
}

test("a single export request, an array of them and NDJSON all parse", () => {
  const one = traces("a", [span(1)]);
  assert.deepEqual(parseOtlpJson(JSON.stringify(one)), [one]);
  assert.deepEqual(parseOtlpJson(JSON.stringify([one, one])), [one, one]);
  assert.deepEqual(parseOtlpJson(`${JSON.stringify(one)}\n\n${JSON.stringify(one)}\n`), [one, one]);
});

test("a line that is not an export request is refused with its line number", () => {
  assert.throws(
    () => parseOtlpJson(`${JSON.stringify(traces("a", [span(1)]))}\n{"hello": 1}\n`),
    /line 2.*resourceSpans or resourceLogs/,
  );
  assert.throws(() => parseOtlpJson("not json\n"), /line 1/);
});

test("small files go in one request per signal, resource and scope kept", () => {
  const logs = {
    resourceLogs: [
      {
        resource: { attributes: [] },
        scopeLogs: [{ scope: { name: "l" }, logRecords: [{ body: { stringValue: "hi" } }] }],
      },
    ],
  };
  const batches = batchReplay([traces("a", [span(1), span(2)]), traces("b", [span(3)]), logs], {
    maxItems: 100,
    maxBytes: 1_000_000,
  });
  assert.deepEqual(
    batches.map((b) => [b.signal, b.items]),
    [
      ["traces", 3],
      ["logs", 1],
    ],
  );
  assert.deepEqual(spanNames(batches[0] as ReplayBatch), ["s1", "s2", "s3"]);
  const body = (batches[0] as ReplayBatch).body as ReturnType<typeof traces>;
  assert.deepEqual(
    body.resourceSpans.map((rs) => rs.resource.attributes[0]?.value.stringValue),
    ["a", "b"],
  );
});

test("batches stay under the span cap and keep every span once, in order", () => {
  const spans = Array.from({ length: 25 }, (_, i) => span(i));
  const batches = batchReplay([traces("a", spans)], { maxItems: 10, maxBytes: 1_000_000 });
  assert.deepEqual(
    batches.map((b) => b.items),
    [10, 10, 5],
  );
  assert.deepEqual(
    batches.flatMap(spanNames),
    spans.map((s) => s.name),
  );
  for (const batch of batches) {
    const body = batch.body as ReturnType<typeof traces>;
    assert.equal(
      body.resourceSpans[0]?.scopeSpans[0]?.scope.name,
      "lib",
      "each batch repeats the scope",
    );
  }
});

test("batches stay under the byte cap", () => {
  const spans = Array.from({ length: 40 }, (_, i) => span(i, "x".repeat(200)));
  const maxBytes = 2_000;
  const batches = batchReplay([traces("a", spans)], { maxItems: 5_000, maxBytes });
  assert.ok(batches.length > 1);
  for (const batch of batches) {
    assert.ok(
      JSON.stringify(batch.body).length <= maxBytes,
      `batch of ${batch.items} under ${maxBytes}`,
    );
  }
  assert.equal(batches.flatMap(spanNames).length, 40);
});

test("a span too large for one request is refused, not sent", () => {
  assert.throws(
    () =>
      batchReplay([traces("a", [span(1, "x".repeat(5_000))])], { maxItems: 10, maxBytes: 1_000 }),
    /larger than/,
  );
});

test("empty resources and scopes are skipped", () => {
  const batches = batchReplay([traces("a", []), { resourceSpans: [] }], {
    maxItems: 10,
    maxBytes: 1_000,
  });
  assert.deepEqual(batches, []);
});

test("the replay limits match ingest's and stay under them", () => {
  assert.equal(INGEST_MAX_ITEMS, MAX_SPANS);
  assert.equal(INGEST_MAX_BODY_BYTES, MAX_BODY_BYTES);
  assert.ok(DEFAULT_REPLAY_LIMITS.maxItems <= MAX_SPANS);
  assert.ok(DEFAULT_REPLAY_LIMITS.maxBytes < MAX_BODY_BYTES);
});
