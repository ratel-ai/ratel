import assert from "node:assert/strict";
import { test } from "node:test";
import { storedSpanEvents, storedSpanLinks } from "./span-events";
import { toOtelSpanRows } from "./span-rows";
import type { DecodedSpan } from "./types";

function span(overrides: Partial<DecodedSpan> = {}): DecodedSpan {
  return {
    traceId: "0123456789abcdef0123456789abcdef",
    spanId: "0123456789abcdef",
    parentSpanId: null,
    name: "invoke_agent claude",
    kind: 1,
    startUnixMs: 1_750_000_000_000,
    endUnixMs: 1_750_000_060_000,
    attributes: {},
    events: [],
    statusCode: 1,
    resourceAttributes: {},
    scopeName: "beluga",
    ...overrides,
  };
}

const COMPACTION = {
  name: "ratel.compaction",
  timeUnixMs: 1_750_000_020_000,
  attributes: {
    "ratel.compaction.trigger": "auto",
    "ratel.compaction.pre_tokens": 180_000,
    "ratel.compaction.post_tokens": 42_000,
  },
};

test("keeps a span event with its name, time and content-free attributes", () => {
  const { value, truncated } = storedSpanEvents(span({ events: [COMPACTION] }));
  assert.deepEqual(value, [COMPACTION]);
  assert.equal(truncated, false);
});

test("drops an event that carries only content, and strips content keys from the others", () => {
  const { value } = storedSpanEvents(
    span({
      events: [
        {
          name: "gen_ai.client.inference.operation.details",
          timeUnixMs: 1,
          attributes: { "gen_ai.input.messages": "[]", "gen_ai.output.messages": "[]" },
        },
        {
          name: "ratel.permission.decision",
          timeUnixMs: 2,
          attributes: {
            "gen_ai.tool.name": "Bash:git",
            "ratel.permission.decision": "allow",
            "gen_ai.tool.call.arguments": "{}",
            "http.url": "x",
          },
        },
        { name: "marker", timeUnixMs: 3, attributes: {} },
      ],
    }),
  );
  assert.deepEqual(value, [
    {
      name: "ratel.permission.decision",
      timeUnixMs: 2,
      attributes: { "gen_ai.tool.name": "Bash:git", "ratel.permission.decision": "allow" },
    },
    { name: "marker", timeUnixMs: 3, attributes: {} },
  ]);
});

test("the question asked in a wait for a person is content", () => {
  const { value } = storedSpanEvents(
    span({
      events: [
        {
          name: "ratel.human.wait",
          timeUnixMs: 1,
          attributes: { "ratel.wait.kind": "question", "ratel.wait.question": "Which branch?" },
        },
      ],
    }),
  );
  assert.deepEqual(value, [
    { name: "ratel.human.wait", timeUnixMs: 1, attributes: { "ratel.wait.kind": "question" } },
  ]);
});

test("an exception event keeps its type, message and stack trace, and drops its content", () => {
  const { value } = storedSpanEvents(
    span({
      statusCode: 2,
      events: [
        {
          name: "exception",
          timeUnixMs: 2,
          attributes: {
            "exception.type": "AI_APICallError",
            "exception.message": "provider returned 503",
            "exception.stacktrace": "Error: 503\n    at call",
            "gen_ai.input.messages": "secret prompt",
            "http.url": "https://provider.test/v1?token=x",
          },
        },
      ],
    }),
  );
  assert.deepEqual(value, [
    {
      name: "exception",
      timeUnixMs: 2,
      attributes: {
        "exception.type": "AI_APICallError",
        "exception.message": "provider returned 503",
        "exception.stacktrace": "Error: 503\n    at call",
      },
    },
  ]);
});

test("a long exception is cut to size, so it and the events after it are kept", () => {
  const exception = {
    name: "exception",
    timeUnixMs: 1_750_000_010_000,
    attributes: {
      "exception.type": "Boom",
      // The worst case: JSON writes each of these characters as six bytes.
      "exception.message": "\u0001".repeat(50_000),
      "exception.stacktrace": "\u0001".repeat(50_000),
    },
  };
  const { value, truncated } = storedSpanEvents(span({ events: [exception, COMPACTION] }));
  assert.deepEqual(
    value?.map((event) => event.name),
    ["exception", "ratel.compaction"],
  );
  assert.equal(value?.[0].attributes["exception.type"], "Boom");
  assert.equal(String(value?.[0].attributes["exception.message"]).length, 1_024);
  assert.equal(String(value?.[0].attributes["exception.stacktrace"]).length, 4_096);
  assert.equal(truncated, true);
});

test("the exceptions of one span share one stack trace budget", () => {
  const exception = {
    name: "exception",
    timeUnixMs: 1_750_000_010_000,
    attributes: { "exception.type": "Boom", "exception.stacktrace": "x".repeat(3_000) },
  };
  const { value, truncated } = storedSpanEvents(
    span({ events: [...Array(20).fill(exception), COMPACTION] }),
  );
  assert.equal(value?.length, 21);
  assert.deepEqual(
    value
      ?.slice(0, 3)
      .map((event) => String(event.attributes["exception.stacktrace"] ?? "").length),
    [3_000, 1_096, 0],
  );
  assert.equal(truncated, true);
});

test("exceptions never take the room of the other events of the span", () => {
  const exception = {
    name: "exception",
    timeUnixMs: 1_750_000_010_000,
    attributes: { "exception.type": "Boom", "exception.message": "x".repeat(1_024) },
  };
  const { value, truncated } = storedSpanEvents(
    span({ events: [...Array(300).fill(exception), COMPACTION, exception] }),
  );
  assert.equal(value?.[0].name, "exception");
  assert.deepEqual(value?.at(-1), COMPACTION, "in the order they arrived");
  assert.equal(truncated, true);
  assert.ok(Buffer.byteLength(JSON.stringify(value)) <= 32 * 1024);
});

test("an exception's text loses the credentials of its URLs, also where the cut falls", () => {
  const url = "https://user:hunter2@api.test/v1?api_key=abc123&page=2";
  const { value } = storedSpanEvents(
    span({
      events: [
        {
          name: "exception",
          timeUnixMs: 1,
          attributes: {
            "exception.message": `GET ${url} failed`,
            "exception.stacktrace": `${"x".repeat(4_075)} https://user:hunter2@api.test`,
          },
        },
      ],
    }),
  );
  const attributes = value?.[0].attributes;
  assert.equal(
    attributes?.["exception.message"],
    "GET https://user:[REDACTED]@api.test/v1?api_key=[REDACTED]&page=2 failed",
  );
  assert.doesNotMatch(String(attributes?.["exception.stacktrace"]), /hunter/);
});

test("an exception value that is not text is not kept", () => {
  const { value } = storedSpanEvents(
    span({
      events: [
        {
          name: "exception",
          timeUnixMs: 1,
          attributes: { "exception.type": "Boom", "exception.message": { nested: "text" } },
        },
      ],
    }),
  );
  assert.deepEqual(value?.[0].attributes, { "exception.type": "Boom" });
});

test("exception keys are not kept on another event", () => {
  const { value } = storedSpanEvents(
    span({
      events: [
        { name: "log", timeUnixMs: 1, attributes: { "exception.type": "Boom" } },
        {
          name: "ratel.hook",
          timeUnixMs: 2,
          attributes: { "ratel.hook.name": "PreToolUse", "exception.message": "not stored" },
        },
      ],
    }),
  );
  assert.deepEqual(value, [
    { name: "ratel.hook", timeUnixMs: 2, attributes: { "ratel.hook.name": "PreToolUse" } },
  ]);
});

test("a span with no event stores null", () => {
  assert.deepEqual(storedSpanEvents(span()), { value: null, truncated: false });
});

test("bounds the number of events and reports the cut", () => {
  const events = Array.from({ length: 300 }, (_, index) => ({
    name: "ratel.hook",
    timeUnixMs: index,
    attributes: { "ratel.hook.name": `hook-${index}` },
  }));
  const { value, truncated } = storedSpanEvents(span({ events }));
  assert.equal(value?.length, 256);
  assert.equal(truncated, true);
});

test("bounds the bytes of the stored events", () => {
  const events = Array.from({ length: 100 }, (_, index) => ({
    name: "ratel.human.wait",
    timeUnixMs: index,
    attributes: { "ratel.hook.name": "q".repeat(1_000) },
  }));
  const { value, truncated } = storedSpanEvents(span({ events }));
  assert.ok(value && value.length < 100);
  assert.ok(Buffer.byteLength(JSON.stringify(value), "utf8") <= 32 * 1024);
  assert.equal(truncated, true);
});

test("keeps a span link with valid ids and its content-free attributes", () => {
  const { value } = storedSpanLinks(
    span({
      links: [
        {
          traceId: "ABCDEFabcdef0123456789abcdef0123",
          spanId: "fedcba9876543210",
          attributes: { "ratel.link.kind": "background_task", "gen_ai.input.messages": "[]" },
        },
        { traceId: "", spanId: "fedcba9876543210", attributes: {} },
        { traceId: "abcdefabcdef0123456789abcdef0123", spanId: "0000000000000000", attributes: {} },
      ],
    }),
  );
  assert.deepEqual(value, [
    {
      traceId: "abcdefabcdef0123456789abcdef0123",
      spanId: "fedcba9876543210",
      attributes: { "ratel.link.kind": "background_task" },
    },
  ]);
});

test("a span with no link stores null", () => {
  assert.deepEqual(storedSpanLinks(span()), { value: null, truncated: false });
  assert.deepEqual(storedSpanLinks(span({ links: [] })), { value: null, truncated: false });
});

test("a span row stores its events and links", () => {
  const input = span({
    events: [COMPACTION],
    links: [
      { traceId: "abcdefabcdef0123456789abcdef0123", spanId: "fedcba9876543210", attributes: {} },
    ],
  });
  const [row] = toOtelSpanRows("project-1", [input]);
  assert.deepEqual(row.events, [COMPACTION]);
  assert.deepEqual(row.links, [
    { traceId: "abcdefabcdef0123456789abcdef0123", spanId: "fedcba9876543210", attributes: {} },
  ]);
  assert.equal(row.attrsTruncated, false);
});
