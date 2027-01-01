import assert from "node:assert/strict";
import { test } from "node:test";
import { A, fake, VENDOR_KEY_SAMPLES } from "@/lib/ingest/pii/__fixtures__/vendor-key-samples";
import { policyOf } from "@/lib/ingest/pii/presets";
import { VENDOR_KEY_RULES } from "@/lib/ingest/pii/rules/vendor-keys";
import { redactSpans } from "@/lib/ingest/pii/telemetry";
import type { Organization } from "@/lib/platform/organizations";
import { type PersistSpansDeps, persistDecodedSpans } from "./ingest-spans";
import type { OtelSpanRow } from "./span-rows";
import type { DecodedSpan } from "./types";

/** AOBS-7: an `otel_spans` row keeps its span's events and links. */

const ORG = { id: "org-a", slug: "org-a" } as Organization;
const HOOK = {
  name: "ratel.hook",
  timeUnixMs: 1_700_000_000_100,
  attributes: { "ratel.hook.name": "PreToolUse", "ratel.hook.duration_ms": 12 },
};
const LINK = {
  traceId: "c".repeat(32),
  spanId: "d".repeat(16),
  attributes: { "ratel.link.kind": "background_task" },
};

function root(overrides: Partial<DecodedSpan> = {}): DecodedSpan {
  return {
    traceId: "b".repeat(32),
    spanId: "3".repeat(16),
    parentSpanId: null,
    name: "invoke_agent claude",
    kind: 1,
    startUnixMs: 1_700_000_000_000,
    endUnixMs: 1_700_000_000_200,
    attributes: { "gen_ai.operation.name": "invoke_agent" },
    events: [HOOK],
    links: [LINK],
    statusCode: 0,
    resourceAttributes: { "service.name": "beluga" },
    scopeName: "beluga",
    ...overrides,
  };
}

function harness() {
  const h = { spanRows: [] as OtelSpanRow[], traceEvents: [] as unknown[] };
  const deps = {
    insertEventsWithMetrics: async (_projectId: string, rows: unknown[]) => rows.length,
    insertTraceEvents: async (_projectId: string, rows: unknown[]) => {
      h.traceEvents.push(...rows);
      return { accepted: rows.length };
    },
    insertOtelSpans: async (_projectId: string, rows: OtelSpanRow[]) => {
      h.spanRows.push(...rows);
      return { accepted: rows.length };
    },
    traceTurns: { enqueueBuild: async () => null, scheduleProjectDrain: () => {} },
    agentSpanDedupe: null,
    logError: () => {},
    captureFailure: () => {},
  } as unknown as PersistSpansDeps;
  return { h, deps };
}

async function persist(deps: PersistSpansDeps, spans: DecodedSpan[]) {
  const result = await persistDecodedSpans(
    spans,
    { projectId: "project-1", organization: ORG, endpoint: "/v1/traces" },
    deps,
  );
  assert.ok(result.ok);
}

test("the row keeps the span's events and links", async () => {
  const { h, deps } = harness();
  await persist(deps, [root()]);
  assert.deepEqual(h.spanRows[0].events, [HOOK]);
  assert.deepEqual(h.spanRows[0].links, [LINK]);
});

test("a failed span keeps its status message and exception event", async () => {
  const exception = {
    name: "exception",
    timeUnixMs: 1_700_000_000_050,
    attributes: {
      "exception.type": "AI_APICallError",
      "exception.message": "Service unavailable",
      "exception.stacktrace": "Error: 503",
    },
  };
  const { h, deps } = harness();
  await persist(deps, [
    root({
      name: "chat gpt-5",
      statusCode: 2,
      statusMessage: "Provider returned 503",
      events: [exception],
    }),
  ]);
  assert.equal(h.spanRows[0].statusCode, 2);
  assert.equal(h.spanRows[0].statusMessage, "Provider returned 503");
  assert.deepEqual(h.spanRows[0].events, [exception]);
});

test("a span with no event and no link stores neither", async () => {
  const { h, deps } = harness();
  await persist(deps, [root({ events: [], links: [] })]);
  assert.equal(h.spanRows[0].events, null);
  assert.equal(h.spanRows[0].links, null);
});

/** A failed tool call with the same text in every place that holds the words of an error. */
function failed(text: string): DecodedSpan {
  return root({
    name: "execute_tool search",
    attributes: { "gen_ai.operation.name": "execute_tool", "gen_ai.tool.name": "search" },
    statusCode: 2,
    statusMessage: text,
    events: [
      {
        name: "exception",
        timeUnixMs: 1_700_000_000_050,
        attributes: {
          "exception.type": "AuthenticationError",
          "exception.message": text,
          "exception.stacktrace": `Error: ${text}\n    at call (/app/src/client.ts:42:7)`,
        },
      },
    ],
  });
}

function storedErrorTexts(h: ReturnType<typeof harness>["h"]) {
  const [row] = h.spanRows;
  const attributes = row.events?.[0].attributes ?? {};
  const [call] = h.traceEvents as { payload: Record<string, unknown> }[];
  return {
    status: row.statusMessage,
    message: attributes["exception.message"],
    stacktrace: attributes["exception.stacktrace"],
    toolCall: call.payload.error_text,
  };
}

test("no stored error text holds a key, whatever the project's settings", async () => {
  assert.deepEqual(
    Object.keys(VENDOR_KEY_SAMPLES).sort(),
    VENDOR_KEY_RULES.map((rule) => rule.id).sort(),
  );
  for (const [id, { pos }] of Object.entries(VENDOR_KEY_SAMPLES)) {
    for (const sample of pos) {
      const [text, value] = typeof sample === "string" ? [sample, sample] : sample;
      const { h, deps } = harness();
      await persist(deps, [failed(`401 from provider, aws secret ${text} was refused`)]);
      for (const [place, stored] of Object.entries(storedErrorTexts(h))) {
        assert.ok(!String(stored).includes(value), `${id} in ${place}: ${stored}`);
        assert.match(String(stored), /401 from provider/, `${id} in ${place}`);
        assert.match(String(stored), /was refused/, `${id} in ${place}`);
      }
      assert.ok(
        !JSON.stringify([h.spanRows, h.traceEvents]).includes(JSON.stringify(value).slice(1, -1)),
        id,
      );
    }
  }
});

test("no copy of an error's text holds a key, whichever field the sender used", async () => {
  const key = fake("sk-", "ant-", "api03-", A(93, "k"));
  const text = `401 ${key} refused`;
  const exception = (attributes: Record<string, string>) => ({
    events: [{ name: "exception", timeUnixMs: 1_700_000_000_050, attributes }],
  });
  const tool = { "gen_ai.operation.name": "execute_tool", "gen_ai.tool.name": "search" };
  const agent = { "gen_ai.operation.name": "invoke_agent", "gen_ai.agent.name": "a" };
  const places: Record<string, Partial<DecodedSpan>> = {
    "status message": { statusMessage: text },
    "exception.type of an event": exception({ "exception.type": text }),
    "exception.message of an event": exception({ "exception.message": text }),
    "exception.stacktrace of an event": exception({ "exception.stacktrace": text }),
    resource: { resourceAttributes: { "service.name": "a", "error.message": text } },
  };
  for (const name of [
    "error.type",
    "error_type",
    "error.code",
    "error.message",
    "exception.type",
    "exception.message",
    "exception.stacktrace",
    "error",
    "error_class",
    "error_message",
    "error.stack",
    "errorMessage",
    "exception",
    "exception.cause",
    "llm.error",
    "otel.status_description",
    "error-message",
    "APIError",
    "stacktrace",
    "langfuse.observation.status_message",
  ]) {
    places[`span attribute ${name}`] = { attributes: { [name]: text } };
  }
  for (const [place, overrides] of Object.entries(places)) {
    for (const kind of [tool, agent]) {
      const { h, deps } = harness();
      const attributes = { ...kind, ...overrides.attributes };
      await persist(deps, [root({ statusCode: 2, ...overrides, attributes })]);
      const stored = JSON.stringify([h.spanRows, h.traceEvents]);
      assert.doesNotMatch(stored, /kkk|api03/, place);
      assert.match(stored, /401 \[API_KEY\] refused/, place);
    }
  }
});

test("a large error text does not hold the process", async () => {
  // Names of people are looked for in the fields around them: a field for each is the slow case.
  const fields = Array.from({ length: 6_000 }, (_, i) => [`full_name${i}`, "abcdef"]);
  const header = `-----BEGIN ${"PRIVATE"} KEY-----\n`;
  const texts = [JSON.stringify(Object.fromEntries(fields)), header.repeat(150_000)];
  for (const text of texts) {
    const { h, deps } = harness();
    const start = performance.now();
    await persist(deps, [failed(text)]);
    const took = performance.now() - start;
    assert.ok(took < 5_000, `${took} ms`);
    assert.equal(h.spanRows.length, 1);
  }
});

test("a value with symbols after the word token is not stored", async () => {
  for (const said of ["Unauthorized token", "unknown token", "Unexpected token", "Invalid token"]) {
    const { h, deps } = harness();
    await persist(deps, [failed(`${said}: aB#9xK2mQ7pLz4wVb8`)]);
    assert.doesNotMatch(JSON.stringify([h.spanRows, h.traceEvents]), /aB#9xK2/, said);
  }
});

test("a large error text that is mostly keys keeps its words", async () => {
  const key = fake("sk-", "ant-", "api03-", A(93, "k"));
  const { h, deps } = harness();
  await persist(deps, [failed(`refused ${`${key} `.repeat(500)}`)]);
  assert.match(h.spanRows[0].statusMessage ?? "", /^refused \[API_KEY\] \[API_KEY\]/);
});

test("a key that the read limit of a large error text cuts in two is not stored", async () => {
  const key = fake("sk-", "ant-", "api03-", A(93, "k"));
  for (let at = 32_768 - key.length - 1; at <= 32_768; at += 20) {
    // Keys before it make the masked text shorter than what was read.
    const text = `${`${key} `.repeat(200)}`.padEnd(at, "x ").slice(0, at - 1);
    const { h, deps } = harness();
    await persist(deps, [failed(`${text} ${key} ${"y ".repeat(10_000)}`)]);
    assert.doesNotMatch(JSON.stringify([h.spanRows, h.traceEvents]), /kkkk|api03/);
  }
});

test("the text of an error without a key is stored as sent", async () => {
  for (const text of [
    "404 Not Found: no RFI-047 on PRJ-2041",
    "HTTP 429 Too Many Requests, retry after 20s (request req_011CQx7hYf2vQp9sK3mZ8aLd)",
    "model claude-sonnet-4-5-20250929 is not available, use gpt-5-mini-2025-08-07",
    "span 0123456789abcdef of trace 0af7651916cd43dd8448eb211c80319c timed out",
    "commit 180a9a36d3ceb7b10681a7a251c2d5a5f55dbd22 has no parent",
    "sha256:9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08 not found",
    "order 5f0c7a2e-6d0b-4a53-9c0e-0d8d1f3e7b11 is locked by ana@example.com",
    "ENOENT: no such file or directory, open '/app/node_modules/openai/dist/index.mjs'",
    "maximum context length is 128000 tokens, max_tokens: 4096, token_count=131072",
    "Invalid API key provided. The password is incorrect; token expired",
    '{"error":{"type":"invalid_request_error","code":"context_length_exceeded","param":null}}',
    "SyntaxError: Unexpected token < in JSON at position 0",
    "ReferenceError: Unexpected token: 'myFunction' at line 12",
    "Unexpected token: Name(foo), expected token: Punct(;)",
    "Unknown token: <|endoftext|> is not in the vocabulary",
    "Invalid Token req_011CQx7hYf2vQp9sK3mZ8aLd",
    "Missing credentials: src/auth.ts:12",
    "Could not load credentials: InvalidCredentialsError",
    '{"token":"identifier","line":12}',
    '{"api_key":"required","detail":"set the header"}',
  ]) {
    const { h, deps } = harness();
    await persist(deps, [failed(text)]);
    assert.deepEqual(storedErrorTexts(h), {
      status: text,
      message: text,
      stacktrace: `Error: ${text}\n    at call (/app/src/client.ts:42:7)`,
      toolCall: text,
    });
  }
});

test("a key where the cut falls does not stay in part", async () => {
  const key = fake("sk-", "ant-", "api03-", A(93, "k"));
  for (const max of [500, 1_024, 4_096]) {
    for (const before of [5, 20, 60, 100]) {
      const { h, deps } = harness();
      await persist(deps, [failed(`${"x".repeat(max - before - 1)} ${key} refused`)]);
      assert.doesNotMatch(JSON.stringify([h.spanRows, h.traceEvents]), /kkk|api03/);
    }
  }
});

test("a key that PII redaction masked keeps that one mask", async () => {
  const key = fake("sk-", "ant-", "api03-", A(93));
  const text = `Bearer ${key} and api_key=${key} for ana@example.com refused`;
  const { h, deps } = harness();
  const policy = policyOf({ preset: "standard", overrides: {}, maskStyle: "label" }, null);
  deps.redaction = {
    enabled: async () => true,
    spans: async (_projectId, spans) => {
      await redactSpans(spans, policy);
    },
  };
  await persist(deps, [failed(text)]);
  const masked = "Bearer [API_KEY] and api_key=[API_KEY] for [EMAIL] refused";
  const stored = storedErrorTexts(h);
  assert.equal(stored.status, masked);
  assert.equal(stored.message, masked);
  assert.equal(stored.toolCall, masked);
});
